# Vendored front-end libraries

Served as static ES modules, so the site needs no CDN and no build step.

| File | Source | License |
| --- | --- | --- |
| `anime.esm.min.js` | `animejs@4.5.0`, `dist/bundles/anime.esm.min.js`, unmodified | MIT (`anime-LICENSE.txt`) |
| `three.min.js` | `three@0.187.0`, tree-shaken to the classes `js/scene.js` uses | MIT (`three-LICENSE.txt`) |

three.js r187 no longer ships minified builds, so `three.min.js` is built with esbuild from this entry file:

```js
// three-entry.js
export {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, PlaneGeometry,
  ShaderMaterial, DataTexture, NearestFilter, SRGBColorSpace, Color, AdditiveBlending,
  Vector2, Vector3, Timer, MathUtils, HalfFloatType, NeutralToneMapping, REVISION,
} from "three";
export { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
```

```bash
npm install three@0.187.0 esbuild
npx esbuild three-entry.js --bundle --format=esm --minify --legal-comments=inline --target=es2020 --outfile=three.min.js
```

If `js/scene.js` starts importing another three.js class, add it to the entry file and rebuild.

The fonts in `../assets/fonts` (Hubot Sans, Mona Sans, Martian Mono) are the Latin subsets
from Fontsource (`@fontsource-variable/*@5.3.1`), each with its SIL Open Font License alongside.

`../js/ledfont.js` holds the status board's 7 × 12 LED glyphs, rasterized from
Departure Mono (`@fontsource/departure-mono@5.2.2`) at its native 11 px size;
its license is `../assets/fonts/departure-mono-OFL.txt`.
