# sunshine — feature list

A web-based sun visualizer. Starting point: the basic features of the Android app
Sunshine Compass (Dr. Ludger Bischofs), rebuilt as a mobile web page.

1. **Location** — latitude, longitude, altitude from the Geolocation API; shown on screen.
2. **Sun position math** — azimuth and elevation for any place and time
   (NOAA / NREL SPA formulas, or SunCalc).
3. **Today's times** — sunrise, sun transit (solar noon), sunset.
4. **True-north compass** — device heading corrected by magnetic declination (WMM).
5. **AR camera view** — live rear camera (`getUserMedia`) with the sun path drawn over it:
   - today's path, with hour marks
   - the current sun position
   - the solstice paths (shortest and longest day)
6. **Any date** — pick a date (and time) instead of today.
7. **Permissions flow** — one tap that asks for camera, motion/orientation (iOS
   `DeviceOrientationEvent.requestPermission()`), and location; clear fallback if one is denied.
8. **Field-of-view handling** — the web can't read the camera's FOV: a default value, a
   manual adjustment, and calibration (below).
9. **Automatic sun lock** — when the sun is in the camera image, image analysis finds it and
   locks the drawn sun to it; no user action.
   - Detection: downsampled video frames, the brightest saturated round blob, searched only
     within a window around the predicted position (rejects lamps and reflections).
   - The offset between detected and predicted position corrects heading (and pitch/roll),
     smoothed over frames; the correction persists after the sun leaves the frame.
   - FOV from motion: as the phone turns, sensor rotation versus how far the sun moves in
     pixels gives the field of view, so item 8's manual adjustment becomes a fallback.
   - Shows when it is locked versus running on the raw compass.
10. **HTTPS hosting** — required for camera and sensors.
11. **Measurement mode** — find the date the sun's path reaches a point in the scene
    (e.g. the edge of a window: the last morning the sun shines in your face).
    - Today's path stays drawn; one or two extra paths (A, B), each driven by its own
      year control (slider or similar) spanning the whole year. Moving the control changes
      the date; the path follows smoothly. The date is shown on the control and the path.
    - Move the control until the path meets a visual point, then read off the date.
    - With both A and B set, the span between them is shown as a date window
      (e.g. "sun through this window: Mar 3 – Oct 9").
    - Across a full year the path sweeps out and back (it turns around at each solstice), so
      it meets a point on two dates; the control makes clear which one is set, and the
      mirror date is shown alongside.
    - Freeze: hold the current camera frame and orientation so you can put the phone down
      and adjust paths without keeping it aimed.
