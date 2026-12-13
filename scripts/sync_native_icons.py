import json
import shutil
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT_DIR / "www" / "assets"


def sync_android_icons(base_dir: Path | None = None) -> None:
    root = base_dir or ROOT_DIR
    res_dir = root / "android" / "app" / "src" / "main" / "res"
    if not res_dir.exists():
        raise FileNotFoundError(f"Android res directory not found: {res_dir}")

    icon_192 = ASSETS_DIR / "icon-192.png"
    icon_512 = ASSETS_DIR / "icon-512.png"
    if not icon_192.is_file() or not icon_512.is_file():
        raise FileNotFoundError("Missing icon-192.png or icon-512.png in www/assets")

    # Remove adaptive XML overrides so PNG icons render uniformly across all API levels
    anydpi_dir = res_dir / "mipmap-anydpi-v26"
    if anydpi_dir.exists():
        shutil.rmtree(anydpi_dir)

    buckets = {
        "mipmap-mdpi": icon_192,
        "mipmap-hdpi": icon_192,
        "mipmap-xhdpi": icon_192,
        "mipmap-xxhdpi": icon_512,
        "mipmap-xxxhdpi": icon_512,
    }
    for bucket, src in buckets.items():
        target_dir = res_dir / bucket
        target_dir.mkdir(parents=True, exist_ok=True)
        for filename in ("ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"):
            dest = target_dir / filename
            if dest.exists() or filename in ("ic_launcher.png", "ic_launcher_round.png"):
                shutil.copy2(src, dest)

    print(f"Synced Android launcher icons into {res_dir}")


def sync_ios_icons(base_dir: Path | None = None) -> None:
    root = base_dir or ROOT_DIR
    appicon_dir = root / "ios" / "App" / "App" / "Assets.xcassets" / "AppIcon.appiconset"
    if not appicon_dir.exists():
        raise FileNotFoundError(f"iOS AppIcon.appiconset not found: {appicon_dir}")

    icon_1024 = ASSETS_DIR / "icon-1024.png"
    if not icon_1024.is_file():
        raise FileNotFoundError("Missing icon-1024.png in www/assets")

    dest_file = appicon_dir / "AppIcon-512@2x.png"
    shutil.copy2(icon_1024, dest_file)

    contents = {
        "images": [
            {
                "filename": "AppIcon-512@2x.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            }
        ],
        "info": {"author": "xcode", "version": 1},
    }
    (appicon_dir / "Contents.json").write_text(
        json.dumps(contents, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Synced iOS 1024x1024 AppIcon into {appicon_dir}")


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in ("android", "ios", "all"):
        print("Usage: python sync_native_icons.py [android|ios|all]")
        sys.exit(1)

    target = sys.argv[1]
    if target in ("android", "all"):
        sync_android_icons()
    if target in ("ios", "all"):
        sync_ios_icons()


if __name__ == "__main__":
    main()
