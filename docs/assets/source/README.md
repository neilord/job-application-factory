# README assets

Sources for the images in `docs/assets/`. The demo is an illustrative motion
graphic with fictional data, not a recording of a real run.

Regenerate the logo and pipeline SVGs:

```bash
node docs/assets/source/make-svgs.mjs docs/assets
```

Regenerate `demo.gif` (needs Chrome and ffmpeg; frames go to a temporary folder):

```bash
tmp="$(mktemp -d)" && mkdir "$tmp/frames"
node docs/assets/source/capture.mjs "$PWD/docs/assets/source/scene.html" "$tmp/frames" 12 19.5
ffmpeg -framerate 12 -i "$tmp/frames/f%04d.png" -vf "palettegen=max_colors=128:stats_mode=full" "$tmp/pal.png"
ffmpeg -framerate 12 -i "$tmp/frames/f%04d.png" -i "$tmp/pal.png" -lavfi "paletteuse=dither=none:diff_mode=rectangle" -loop 0 docs/assets/demo.gif
```

The capture script expects macOS Chrome at its default path; edit the path in
`capture.mjs` on other platforms.
