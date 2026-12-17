# /// script
# requires-python = ">=3.10,<3.15"
# dependencies = ["pymobiledevice3==11.75.0"]
# ///
"""Private USB transfer of a specific, externally signed LotusPay build."""

import argparse
import asyncio
import hashlib
import io
import plistlib
import re
import sys
import zipfile
from datetime import datetime, timedelta, timezone
from importlib.metadata import version
from pathlib import Path

from pymobiledevice3 import usbmux
from pymobiledevice3.exceptions import PyMobileDevice3Exception
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.installation_proxy import InstallationProxyService
from pymobiledevice3.services.misagent import ProvisioningProfile


MUX = "127.0.0.1:27015"
DEFAULT_IPA = Path(__file__).resolve().parents[2] / "build" / "LotusPay.ipa"


def normalized_udid(value):
    return value.replace("-", "").lower()


def _as_utc(value):
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def device_matches_udid(device, udid):
    serial = getattr(device, "serial", None)
    if isinstance(serial, str) and serial:
        return normalized_udid(serial) == normalized_udid(udid)
    return bool(device.matches_udid(udid))


def read_metadata(package, expected_bundle, udid):
    names = package.namelist()
    seen = set()
    for entry_name in names:
        if (
            not isinstance(entry_name, str)
            or not entry_name
            or entry_name.startswith(("/", "\\"))
            or "\\" in entry_name
            or re.match(r"^[A-Za-z]:", entry_name)
            or any(part in ("", ".", "..") for part in entry_name.rstrip("/").split("/"))
            or entry_name in seen
        ):
            raise ValueError(f"The IPA contains an unsafe or duplicate archive path: {entry_name}")
        seen.add(entry_name)
    mains = [name for name in names if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)]
    if len(mains) != 1:
        raise ValueError("The IPA must contain exactly one top-level iOS app.")
    root = mains[0].removesuffix("Info.plist")

    def member(name):
        path = root + name
        if names.count(path) != 1 or package.getinfo(path).file_size == 0:
            raise ValueError(f"The IPA has a missing, empty or duplicated {name} entry.")
        return path

    info = plistlib.loads(package.read(member("Info.plist")))
    bundle, build = info.get("CFBundleIdentifier"), info.get("CFBundleVersion")
    if not isinstance(bundle, str) or not re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", bundle):
        raise ValueError("The app lacks a valid bundle identifier.")
    if not isinstance(build, str) or not re.fullmatch(r"[A-Za-z0-9.-]+", build):
        raise ValueError("The app lacks a build number.")
    if expected_bundle and bundle != expected_bundle:
        raise ValueError("The IPA bundle identifier differs from the expected identifier.")
    supported = info.get("CFBundleSupportedPlatforms", [])
    if (
        info.get("CFBundlePackageType") != "APPL"
        or not isinstance(supported, list)
        or "iPhoneOS" not in supported
        or any(platform != "iPhoneOS" for platform in supported)
    ):
        raise ValueError("The archive must contain a physical-device iOS app.")
    executable = info.get("CFBundleExecutable")
    if (
        not isinstance(executable, str)
        or not executable.strip()
        or executable in {".", ".."}
        or ".." in executable
        or not re.fullmatch(r"[^/\\]+", executable)
    ):
        raise ValueError("The app lacks a valid executable name.")
    member(executable)
    member("_CodeSignature/CodeResources")
    profile = ProvisioningProfile(package.read(member("embedded.mobileprovision"))).plist
    now = datetime.now(timezone.utc)
    creation = profile.get("CreationDate")
    if not isinstance(creation, datetime) or _as_utc(creation) > now + timedelta(days=1):
        raise ValueError("The embedded provisioning profile has a missing or future creation date.")
    expiry = profile.get("ExpirationDate")
    if not isinstance(expiry, datetime) or _as_utc(expiry) <= now:
        raise ValueError("The embedded provisioning profile has expired or has no expiry.")
    if _as_utc(creation) >= _as_utc(expiry):
        raise ValueError("The embedded provisioning profile creation date is not before its expiry.")
    platforms = profile.get("Platform")
    if not isinstance(platforms, list) or "iOS" not in platforms or any(platform != "iOS" for platform in platforms):
        raise ValueError("The embedded provisioning profile is not scoped to iOS.")
    entitlements = profile.get("Entitlements", {})
    prefix, _, pattern = entitlements.get("application-identifier", "").partition(".")
    if prefix not in profile.get("ApplicationIdentifierPrefix", []) or not (
        pattern == bundle or pattern == "*" or (pattern.endswith(".*") and bundle.startswith(pattern[:-1]))
    ):
        raise ValueError("The profile's application identifier does not cover this bundle.")
    devices = profile.get("ProvisionedDevices", [])
    if profile.get("ProvisionsAllDevices") or not isinstance(devices, list) or not devices:
        raise ValueError("The profile does not authorize direct installation on registered devices.")
    if udid and not any(isinstance(device, str) and normalized_udid(device) == normalized_udid(udid) for device in devices):
        raise ValueError("The selected iPhone is absent from the IPA provisioning profile.")
    return bundle, build, entitlements.get("get-task-allow") is True


async def transfer(data, identity, udid):
    bundle, build, development = identity
    # The generic CLI can fall back to Wi-Fi after a disconnect. Bind every service to USB.
    async with await create_using_usbmux(serial=udid, connection_type="USB", usbmux_address=MUX, autopair=False) as device:
        if not device.paired:
            raise ValueError("Unlock the iPhone, trust this PC in Apple Devices or iMazing, then retry.")
        if not (device.product_type or "").startswith("iPhone") or normalized_udid(device.udid or "") != normalized_udid(udid):
            raise ValueError("The USB connection does not match the selected iPhone.")
        async with InstallationProxyService(device) as apps:
            await apps.install_from_bytes(data, options={"PackageType": "Developer"} if development else {})
            print("iOS reported installation complete. Checking the installed bundle and build.", flush=True)
            result = await apps.lookup({"BundleIDs": [bundle], "ReturnAttributes": ["CFBundleIdentifier", "CFBundleVersion"]})
            installed = (result or {}).get(bundle, {})
            if installed.get("CFBundleIdentifier") != bundle or installed.get("CFBundleVersion") != build:
                raise ValueError("Installed bundle/build read-back did not match. Check the phone before retrying.")
    print(f"Installed bundle {bundle}, build {build}. The app is ready for the owner's first-launch check.")


async def run(args):
    if args.install and not (args.sha256 and args.bundle_id and args.udid):
        raise ValueError("Install requires the producer's SHA-256, the expected bundle ID and the registered iPhone UDID.")
    if args.sha256 and not re.fullmatch(r"[a-fA-F0-9]{64}", args.sha256):
        raise ValueError("The expected SHA-256 must contain 64 hexadecimal characters.")
    if args.udid and not re.fullmatch(r"(?:[a-fA-F0-9]{8}-?[a-fA-F0-9]{16}|[a-fA-F0-9]{40})", args.udid):
        raise ValueError("Supply one complete registered iPhone UDID.")
    if args.ipa or args.sha256 or args.bundle_id:
        path = args.ipa or DEFAULT_IPA
        if path.suffix.lower() != ".ipa" or not path.is_file():
            raise ValueError("Select an existing signed .ipa file. The default location is build/LotusPay.ipa.")
        data = path.read_bytes()
        checksum = hashlib.sha256(data).hexdigest()
        if args.sha256 and checksum != args.sha256.lower():
            raise ValueError("The IPA differs from the expected SHA-256. Transfer stopped.")
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            identity = read_metadata(package, args.bundle_id, args.udid)
        print(f"IPA bundle {identity[0]}, build {identity[1]}, SHA-256 {checksum}.")
    try:
        devices = await usbmux.select_devices_by_connection_type("USB", usbmux_address=MUX)
    except (PyMobileDevice3Exception, OSError) as error:
        raise ValueError("Windows could not reach Apple's USB service. Open iMazing or install the Apple Mobile Device Service from iTunes for Windows.") from error
    print(f"USB devices connected: {len(devices)}.")
    matched_device = None
    if args.udid:
        matched_device = next((device for device in devices if device_matches_udid(device, args.udid)), None)
        if matched_device is None:
            raise ValueError("The selected device is absent from USB. Connect it with a data cable and unlock it.")
    if args.install:
        target_serial = getattr(matched_device, "serial", None)
        await transfer(data, identity, target_serial if isinstance(target_serial, str) and target_serial else args.udid)
    else:
        print("Preflight only. No app was transferred.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version="pymobiledevice3 " + version("pymobiledevice3"))
    parser.add_argument("--ipa", type=Path)
    parser.add_argument("--sha256")
    parser.add_argument("--bundle-id")
    parser.add_argument("--udid")
    parser.add_argument("--install", action="store_true")
    try:
        asyncio.run(run(parser.parse_args()))
    except (zipfile.BadZipFile, plistlib.InvalidFileException, KeyError, IndexError, AttributeError, TypeError) as error:
        print(f"Unreadable IPA or provisioning metadata ({type(error).__name__}).", file=sys.stderr)
        return 1
    except (PyMobileDevice3Exception, OSError) as error:
        print(f"USB operation did not finish ({type(error).__name__}). Check trust, signing and the installed app before retrying.", file=sys.stderr)
        return 1
    except ValueError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
