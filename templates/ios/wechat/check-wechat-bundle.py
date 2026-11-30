#!/usr/bin/env python3
"""Validate WeChat static linkage, optionally removing Xcode's embedded stub."""

import argparse
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path


def output(*command):
    return subprocess.check_output(command, text=True, stderr=subprocess.PIPE)


def validate(app, sdk_binary=None, remove_stub=True):
    info = plistlib.loads((app / "Info.plist").read_bytes())
    executable = app / info["CFBundleExecutable"]
    binaries = [executable]
    debug_library = app / (executable.name + ".debug.dylib")
    if debug_library.exists():
        binaries.append(debug_library)

    # Both Release executables and Debug's separate library must keep SDK code.
    linked_sdk = False
    for binary in binaries:
        dependencies = output("xcrun", "otool", "-L", str(binary))
        if "WechatOpenSDK.framework/WechatOpenSDK" in dependencies:
            raise ValueError("WeChat is dynamically linked; refusing to remove its framework")
        metadata = output("xcrun", "otool", "-ov", str(binary))
        linked_sdk |= bool(re.search(r"^\s*name\s+0x[0-9a-f]+\s+WXApi\s*$", metadata, re.M))
    if not linked_sdk:
        raise ValueError("WXApi is missing from the app's Objective-C classes")

    privacy = app / "WechatOpenSDKPrivacy.bundle/PrivacyInfo.xcprivacy"
    manifest = plistlib.loads(privacy.read_bytes())
    if not manifest.get("NSPrivacyAccessedAPITypes"):
        raise ValueError("WeChat privacy manifest is missing required API declarations")

    framework = app / "Frameworks/WechatOpenSDK.framework"
    if framework.exists():
        if sdk_binary is None:
            metadata = plistlib.loads((framework / "Info.plist").read_bytes())
            build = output("xcrun", "vtool", "-show-build", str(framework / "WechatOpenSDK"))
            minimums = re.findall(r"^\s*minos\s+(\S+)", build, re.M)
            raise ValueError(
                "Unexpected embedded WeChat framework: "
                f"plist MinimumOSVersion={metadata.get('MinimumOSVersion')}, Mach-O minos={minimums}"
            )
        kind = output("file", "-b", str(sdk_binary))
        if "current ar archive" not in kind or "dynamically linked" in kind:
            raise ValueError("The source WeChat SDK is not a static archive")
        stub = framework / "WechatOpenSDK"
        if output("xcrun", "nm", "-gU", str(stub)).strip():
            raise ValueError("Embedded WeChat framework exports symbols; refusing to remove it")
        extra_resources = {path.name for path in framework.iterdir()} - {
            "WechatOpenSDK", "Info.plist", "_CodeSignature"
        }
        if extra_resources:
            raise ValueError(f"Embedded WeChat framework has resources to preserve: {sorted(extra_resources)}")
        if not remove_stub:
            # Development builds keep the stub: deleting a build product makes the next incremental
            # build sign an emptied framework directory ("bundle format unrecognized").
            print("WeChat bundle OK: WXApi linked, privacy manifest present, codeless stub kept (not an archive)")
            return
        shutil.rmtree(framework)
        print("Removed Xcode's unused WeChat static-framework stub")

    print("WeChat bundle OK: WXApi linked, privacy manifest present, no embedded framework")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="Path to the built .app")
    stub = parser.add_mutually_exclusive_group()
    stub.add_argument("--remove-static-stub", type=Path, metavar="SDK_BINARY",
                      help="Remove only a verified unused stub, using the original static SDK binary (archives)")
    stub.add_argument("--allow-static-stub", type=Path, metavar="SDK_BINARY",
                      help="Verify the same stub but keep it (development builds)")
    args = parser.parse_args()
    try:
        if args.allow_static_stub:
            validate(args.app, args.allow_static_stub, remove_stub=False)
        else:
            validate(args.app, args.remove_static_stub)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f"error: WeChat bundle validation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
