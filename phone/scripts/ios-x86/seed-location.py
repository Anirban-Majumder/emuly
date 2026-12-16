"""Answer "Allow widgets from Maps to use your location?" with Don't Allow, before the boot.
The alert covers the screen about 2 min after boot and takes every touch. x86sim's own seeding (seedperms.py)
answers the app's location question but not the widget one.   python3 -I seed-location.py <clients.plist>..."""
import plistlib, sys

for path in sys.argv[1:]:
    with open(path, "rb") as f:
        data = plistlib.load(f)
    maps = data.setdefault("icom.apple.Maps:", {"BundleId": "com.apple.Maps", "Authorization": 2})
    # 2 is the value locationd writes for "Don't Allow" and 3 the one for "Allow". A boot that showed the alert
    # leaves 1 (asked, no answer yet), and the alert comes back on the next boot: answer that too.
    if maps.get("IncidentalUseMode") not in (2, 3):
        maps["IncidentalUseMode"] = 2
        with open(path, "wb") as f:
            plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
        print("seed-location: answered the Maps widget question in", path)
