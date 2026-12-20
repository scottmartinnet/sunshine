#!/usr/bin/env python3
"""Unpack a sunshine diagnostics file: writes the camera frame and screen images next to it
and prints a summary of the sun lock, orientation and recent detections.

    python3 tools/diag.py sunshine-diag-….json
"""
import base64, json, pathlib, sys

path = pathlib.Path(sys.argv[1])
d = json.loads(path.read_text())
for key in ('rawFrame', 'screen'):
    if d.get(key):
        out = path.with_name(f'{path.stem}-{key}.jpg')
        out.write_bytes(base64.b64decode(d[key].split(',', 1)[1]))
        print('wrote', out)

lock, o = d['lock'], d['orientation']
print(f"\n{d['version']} · {d['time']} · {d['userAgent']}")
print(f"sun az {d['sun']['az']:.2f} alt {d['sun']['alt']:.2f} · predicted px {d['sunPredictedPx']}")
print(f"frame {d['frame']} · display {d['display']} · zoom {d['zoom']}")
print(f"orientation {o['kind']} · screenAngle {o['screenAngle']} · declination {o['declination']:.2f} · iOS offset {o['iosOffsetDeg']}")
print(f"lock {lock['state']} · yaw {lock['yawDeg']:.2f}° pitch {lock['pitchDeg']:.2f}° · fov {lock['fov']:.2f} (sd {lock['fovSd']}) prior {lock['priorFov']:.2f}±{lock['priorFovSd']}")
L = max(d['frame']['w'], d['frame']['h'])
res = [s['residual'] for s in lock['samples'] if s['residual']]
if res:
    px = [((x * x + y * y) ** 0.5) * L for x, y in res]
    print(f"{len(res)} lock samples · residual px median {sorted(px)[len(px) // 2]:.1f} max {max(px):.1f}")
print(f"fov source {d['fov']['source']} · motion estimates {d['fov']['motion']['estimates']}")
print('\nrecent detections (newest last):')
for det in d['detections'][-12:]:
    b = det.get('blob')
    print(f"  -{det['ageMs'] / 1000:5.1f}s  state {det.get('state', '-'):9} predicted {det.get('predicted')}  "
          + (f"blob ({b['x']:.0f},{b['y']:.0f}) r {b['radius']:.0f}" if b else 'no blob'))
