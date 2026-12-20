# sunshine

A mobile web page that draws the sun's path over the live camera view: today's path,
the solstices, any chosen date, and a measurement mode for finding the dates the sun
reaches a point in the scene. See [FEATURES.md](FEATURES.md).

Open it on a phone over HTTPS and tap Start (it asks for camera, motion and location).

## Development

```sh
npm install
npm run dev      # http://localhost:5173 (phones need HTTPS: use a tunnel or local certificate)
npm test
npm run build
```

Pushing to `main` deploys to GitHub Pages.
