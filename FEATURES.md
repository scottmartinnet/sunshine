# sunshine — feature list

A web-based sun visualizer. Starting point: the basic features of the Android app
Sunshine Compass (Dr. Ludger Bischofs), rebuilt as a mobile web page.

1. **Location** — latitude, longitude, altitude from the Geolocation API (used, not displayed).
2. **Sun position math** — azimuth and elevation for any place and time
   (NOAA / NREL SPA formulas, or SunCalc).
3. **True-north compass** — device heading corrected by magnetic declination (WMM).
4. **AR camera view** — live rear camera (`getUserMedia`) with the sun path drawn over it:
   - today's path over the full 24 hours (faded below the horizon), with 24-hour marks
   - the current sun position, including at night below the horizon
   - the solstice paths (shortest and longest day); every path has hour marks
   - a coloured legend naming each path (no labels on the lines)
5. **Any date** — pick a date (and time) instead of today.
6. **Permissions flow** — one tap that asks for camera, motion/orientation (iOS
   `DeviceOrientationEvent.requestPermission()`), and location; clear fallback if one is denied.
7. **Field of view from motion** — the web can't read the camera's FOV, so it is measured
   automatically, any time of day, with no user action:
   - Whenever the phone rests, turns 5–25°, and rests again, the two resting frames are
     compared with the gyroscope's measured rotation; the FOV that best aligns them wins.
   - Uses the gyroscope-only (relative) orientation, not the compass.
   - The median over several pairs is used and saved for next time; skipped for
     featureless or dark scenes.
   - Default value until measured; manual adjustment as a fallback.
8. **Automatic sun lock** — when the sun is in the camera image, image analysis finds it and
   locks the drawn sun to it; no user action.
   - Detection: downsampled video frames, the brightest saturated round blob, searched only
     within a window around the predicted position (rejects lamps and reflections).
   - The offset between detected and predicted position corrects heading (and pitch/roll),
     smoothed over frames; the correction persists after the sun leaves the frame.
   - Also refines the FOV (seeing the sun at different spots in the frame), as a check on
     item 7.
   - Shows when it is locked versus running on the raw compass.
9. **HTTPS hosting** — required for camera and sensors.
10. **Measurement mode** — find the date the sun's path reaches a point in the scene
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
