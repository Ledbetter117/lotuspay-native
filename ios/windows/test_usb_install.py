"""Transport checks using synthetic metadata and mocked services. No IPA or phone is created."""

import asyncio
import contextlib
import io
import plistlib
import unittest
from argparse import Namespace
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import usb_install as usb


BUNDLE = "example.lotus.usbtest"
PHONE = "00000000-00000000000000ab"
ROOT = "Payload/LotusPay.app/"


class MetadataTests(unittest.TestCase):
    def setUp(self):
        self.info = dict(CFBundleIdentifier=BUNDLE, CFBundleVersion="42", CFBundlePackageType="APPL",
                         CFBundleSupportedPlatforms=["iPhoneOS"], CFBundleExecutable="LotusPay")
        self.profile = dict(ExpirationDate=datetime(2099, 1, 1), ApplicationIdentifierPrefix=["TEST"],
                            Entitlements={"application-identifier": "TEST.example.lotus.*"},
                            ProvisionedDevices=[PHONE.replace("-", "").upper()])
        self.names = [ROOT + name for name in ["Info.plist", "LotusPay", "_CodeSignature/CodeResources", "embedded.mobileprovision"]]

    def inspect(self, bundle=BUNDLE, phone=PHONE):
        archive = MagicMock()
        archive.namelist.return_value = self.names
        archive.getinfo.return_value.file_size = 1
        archive.read.side_effect = lambda name: (
            plistlib.dumps(self.info, fmt=plistlib.FMT_BINARY) if name.endswith("Info.plist")
            else plistlib.dumps(self.profile)
        )
        return usb.read_metadata(archive, bundle, phone)

    def test_binary_info_and_profile_membership(self):
        self.assertEqual(self.inspect(), (BUNDLE, "42", False))
        self.profile["Entitlements"]["get-task-allow"] = True
        self.assertEqual(self.inspect(), (BUNDLE, "42", True))

    def test_other_phone_or_bundle_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "absent from the IPA"):
            self.inspect(phone="0" * 40)
        with self.assertRaisesRegex(ValueError, "differs"):
            self.inspect(bundle="other.bundle")
        self.profile["Entitlements"]["application-identifier"] = "TEST.unrelated.*"
        with self.assertRaisesRegex(ValueError, "does not cover"):
            self.inspect()

    def test_all_device_profile_is_rejected_for_registered_phone_route(self):
        self.profile["ProvisionsAllDevices"] = True
        with self.assertRaisesRegex(ValueError, "registered devices"):
            self.inspect()

    def test_expired_or_app_store_profile_is_rejected(self):
        self.profile["ProvisionedDevices"] = []
        with self.assertRaisesRegex(ValueError, "direct installation"):
            self.inspect()
        self.profile["ExpirationDate"] = datetime(2000, 1, 1)
        with self.assertRaisesRegex(ValueError, "expired"):
            self.inspect()

    def test_simulator_missing_signature_marker_and_ambiguous_app_are_rejected(self):
        self.info["CFBundleSupportedPlatforms"] = ["iPhoneSimulator"]
        with self.assertRaisesRegex(ValueError, "physical-device"):
            self.inspect()
        self.info["CFBundleSupportedPlatforms"] = ["iPhoneOS"]
        self.names.remove(ROOT + "_CodeSignature/CodeResources")
        with self.assertRaisesRegex(ValueError, "CodeResources"):
            self.inspect()
        self.names.append("Payload/Another.app/Info.plist")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.inspect()


class EntryTests(unittest.TestCase):
    def args(self, **values):
        return Namespace(**(dict(ipa=None, sha256=None, bundle_id=None, udid=None, install=False) | values))

    def test_usb_count_only_and_absent_target(self):
        listed = MagicMock()
        listed.serial = PHONE
        listed.matches_udid.return_value = False
        with patch.object(usb.usbmux, "select_devices_by_connection_type", AsyncMock(return_value=[listed])) as probe, \
             patch.object(usb, "transfer", AsyncMock()) as install, contextlib.redirect_stdout(io.StringIO()) as output:
            asyncio.run(usb.run(self.args()))
            probe.assert_awaited_once_with("USB", usbmux_address=usb.MUX)
            self.assertIn("USB devices connected: 1", output.getvalue())
            self.assertNotIn(PHONE, output.getvalue())
            with self.assertRaisesRegex(ValueError, "absent from USB"):
                asyncio.run(usb.run(self.args(udid="0" * 40)))
            install.assert_not_awaited()

    def test_hash_and_install_authority_checked_before_device_access(self):
        with patch.object(usb.usbmux, "select_devices_by_connection_type", AsyncMock()) as probe:
            with self.assertRaisesRegex(ValueError, "Install requires"):
                asyncio.run(usb.run(self.args(install=True)))
            with patch.object(Path, "is_file", return_value=True), patch.object(Path, "read_bytes", return_value=b"unit-test bytes"):
                with self.assertRaisesRegex(ValueError, "differs from the expected SHA-256"):
                    asyncio.run(usb.run(self.args(ipa=Path("unit-test.ipa"), sha256="0" * 64, bundle_id=BUNDLE,
                                                  udid=PHONE, install=True)))
            probe.assert_not_awaited()

    def test_usb_service_failure_differs_from_empty_list(self):
        with patch.object(usb.usbmux, "select_devices_by_connection_type", AsyncMock(side_effect=ConnectionRefusedError)):
            with self.assertRaisesRegex(ValueError, "could not reach"):
                asyncio.run(usb.run(self.args()))

    def test_usb_only_install_and_targeted_readback(self):
        device = MagicMock(paired=True, product_type="iPhone-test", udid=PHONE)
        connection = MagicMock()
        connection.__aenter__.return_value = device
        apps = AsyncMock()
        apps.lookup.return_value = {BUNDLE: {"CFBundleIdentifier": BUNDLE, "CFBundleVersion": "42"}}
        service = MagicMock()
        service.__aenter__.return_value = apps
        with patch.object(usb, "create_using_usbmux", AsyncMock(return_value=connection)) as connect, \
             patch.object(usb, "InstallationProxyService", return_value=service), contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(usb.transfer(b"unit-test bytes", (BUNDLE, "42", False), PHONE))
            connect.assert_awaited_once_with(serial=PHONE, connection_type="USB", usbmux_address=usb.MUX, autopair=False)
            apps.install_from_bytes.assert_awaited_once_with(b"unit-test bytes", options={})
            apps.lookup.assert_awaited_once_with({"BundleIDs": [BUNDLE], "ReturnAttributes": ["CFBundleIdentifier", "CFBundleVersion"]})
            apps.lookup.return_value[BUNDLE]["CFBundleVersion"] = "41"
            with self.assertRaisesRegex(ValueError, "read-back did not match"):
                asyncio.run(usb.transfer(b"unit-test bytes", (BUNDLE, "42", True), PHONE))
            apps.install_from_bytes.assert_awaited_with(b"unit-test bytes", options={"PackageType": "Developer"})
            device.paired = False
            with self.assertRaisesRegex(ValueError, "trust this PC"):
                asyncio.run(usb.transfer(b"unit-test bytes", (BUNDLE, "42", True), PHONE))
            self.assertEqual(apps.install_from_bytes.await_count, 2)


if __name__ == "__main__":
    unittest.main()
