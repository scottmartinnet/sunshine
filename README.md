# sunshine

See the sun's path through your phone's camera. sunshine draws where the sun goes
across your sky — today, on the longest and shortest days, and on dates in between —
over the live camera view, so you can see when sunlight will reach a window, a garden
bed or a solar panel.

**Open it on your phone: <https://sunshine.scottmartin.net>**

It runs in the browser; there is nothing to install. Tap **Start** and allow camera,
motion and location access.

## What you see

- **Today's sun path** around the full 24 hours, with a dot and number on each hour
  (24-hour clock). The part below the horizon is faded.
- **The sun itself**, wherever it is — also at night, below the horizon. When it's off
  screen, an arrow at the edge points to it.
- **Any time today**: drag the sun along its path, say to a roofline, to read when it gets
  there. × beside the time at the top brings it back to now.
- **The solstice paths** (dashed): the longest and shortest days, the outer limits of
  where the sun ever goes at your location.
- **A compass horizon** with true-north directions and degree marks.
- **A legend** at the top naming each line by colour.

The buttons at the bottom are sun lock (sun), Measure (ruler), Freeze (pause/play),
Sun data (i) and Settings (gear); one that is on turns yellow. Hour marks use the clock time in effect on
each path's date, daylight saving included.

**Sun data** shows the sun's direction, elevation and strength now, and a table of first light, sunrise, solar noon,
sunset, last light and length of daylight for every path on the view. First and last light are civil twilight: the sun 6°
below the horizon. **Sun energy** is the sunlight each day brings to flat ground under a
clear sky, against the best day of the year; **Strength** is the same for this moment,
against the year's strongest noon.

## Measuring dates

**Measure** answers questions like *"on what date does the morning sun stop shining in
my face through this window?"*

- Drag a path onto the point you care about (the edge of the window, a roofline): the
  line follows your finger. Grabbing today's path starts path **A** there. The **A**
  slider does the same, moving the path evenly between its two extremes, the December
  and June solstices.
- Every path happens on two dates a year, one on each side of the June solstice; both
  are shown.
- Tap **+ B** for a second path. The dates when the sun's path lies between A and B are
  shown as one or two date windows, e.g. *A–B: Mar 8 – Apr 20 (44d), Aug 22 – Oct 4 (44d)*.
- **Freeze** holds the current camera picture and direction, so you can put the phone
  down and adjust the paths. Pinch to zoom in on the frozen picture.

## Accuracy

Phone compasses are often off by 10° or more, especially indoors near metal and wiring.
Two things keep the drawing lined up with what you see:

- **Sun lock.** Point the camera at the sun and tap the sun icon at the bottom. While it is
  on (yellow), image analysis finds the brightest point in view and keeps the compass
  aligned to it; a white circle marks where the camera sees the sun. Tap again to turn it
  off and keep the offset. The offset is shown in degrees at the top, by the compass icon (+ is
  clockwise); × sets it back to 0. Without a camera the sun icon is hidden. A bright spot more than 10° above or below the sun's
  true height is ignored.
- **Camera field of view.** Browsers don't report how wide the camera sees, so sunshine
  measures it: whenever you pause, turn the phone a little (5–25°) and pause again, the
  two still frames are compared with the gyroscope's measured turn. After a few turns
  that agree, the value is used and remembered. You can also set it by hand in
  Settings (⚙); **Auto** goes back to measuring.

Settings also has **Show diagnostics** for the details behind both.

Location comes from GPS and is used only on the phone; nothing is sent anywhere.

## How it works

A static web page (TypeScript, Vite), no server.

- Sun positions are computed on the phone; magnetic declination (magnetic → true
  north) comes from the World Magnetic Model.
- The camera is a pinhole model driven by the browser's device-orientation events,
  with heading and tilt corrections fitted by least squares from sun sightings.
- The field of view is found by searching for the value that best aligns two rest
  frames related by the gyroscope's rotation (normalised cross-correlation).
- Camera, motion sensors and location need HTTPS.

## Development

```sh
npm install
npm run dev      # http://localhost:5173 — phones need HTTPS: use a tunnel or local certificate
npm test
npm run build
npm run check    # runs the build in headless Chrome with a simulated sun, and takes screenshots
```

Without motion sensors (e.g. on a laptop) you can drag the view to look around, and there
is no Freeze button.
Pushing to `main` runs the tests and deploys to GitHub Pages.

## License

[MIT](LICENSE)
