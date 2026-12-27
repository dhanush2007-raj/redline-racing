# Redline asset credits

The following files are bundled locally. The licenses linked below apply to their respective assets. Keep this notice with copies of the project.

## Vehicles

Both vehicles use runtime suspension movement, impact-driven mesh deformation and cockpit modifications including live mirrors, updated instruments and an animated steering column with gloved hands. Both bundled GLB assets use meshoptimizer geometry compression and WebP embedded textures for faster browser loading while keeping the original model geometry, scene hierarchy and CC BY 4.0 credits intact.

- [Toyota Supra mk4](https://sketchfab.com/3d-models/toyota-supra-mk4-8bebdee25b774067929bb33e648533ac) by [Black Snow](https://sketchfab.com/BlackSnow02), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Adapted from the [GLB copy](https://github.com/notsunny951-star/Toyota-Supra-MK4-3D/blob/main/toyota_supra_mk4.glb) by applying meshoptimizer quantization/compression and WebP texture transcoding (stored as `assets/supra.glb`). Redline changes the paint, glass, lighting, plate, exhaust trim, orientation and wheel rig at runtime.
- [2026 Redbull RB22](https://sketchfab.com/3d-models/2026-redbull-rb22-0a3d24a58e0549d591a5a48c22eec383) by [Dave Love SketchFab](https://sketchfab.com/Tyler_Dave), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [compressed GLB](https://github.com/fadzly27/rb22-f1-atlas/blob/main/public/models/rb22.glb) is stored as `assets/rb22.glb`. Runtime changes include orientation, material adjustments, an independently turning wheel rig, rear light, wing lettering and a driver helmet.
- Redline's `.lod` files are reduced versions of the corresponding models for nearby AI vehicles. Vertex positions were transformed into metres in game coordinates, geometry simplified with meshoptimizer and triangles grouped into six materials. Both adaptations retain the credits and [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) terms above.
- [Tokyo Metropolitan Police Department Toyota Crown Patrol Car GRS214](https://commons.wikimedia.org/wiki/File:Tokyo_Metropolitan_Police_Department_Toyota_Crown_Patrol_Car_GRS214.jpg) by Ypy31, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (resized to WebP as `assets/police-tokyo.webp`).
- [2011 Ford Crown Victoria PI - LAPD](https://commons.wikimedia.org/wiki/File:2011_Ford_Crown_Victoria_PI_-_LAPD_(Front-Left).jpg) by LouieRBLX, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) (resized to WebP as `assets/police-us.webp`).
- All manufacturer, team and sponsor marks belong to their respective owners. No endorsement is implied.

## Recorded sound

- [Import car revs on Chassis Dyno with Turbo.wav](https://freesound.org/people/editboy23/sounds/496171/) by editboy23, [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Source for the four straight-six loops.
- [F1 BR 06 Engine Starts 4.wav](https://freesound.org/people/rfhache/sounds/44765/) and [F1.BR.07.InBox.SeveralCars.2.wav](https://freesound.org/people/rfhache/sounds/60049/) by rfhache, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source for the four Formula loops. These are archival recordings from Brazil, not recordings of the RB22.
- Engine samples were excerpted, converted to mono, filtered, pitch-stabilized, crossfaded into loops and level-matched. The game changes pitch and blends the recordings dynamically.
- [Collision](https://freesound.org/people/qubodup/sounds/332058/) by qubodup, [CC0](https://creativecommons.org/publicdomain/zero/1.0/), played with impact-dependent level and pitch.

## Environment and software

- [Asphalt 02](https://polyhaven.com/a/asphalt_02) from Poly Haven, [CC0](https://polyhaven.com/license). The game uses 1K WebP-compressed diffuse, normal and packed material maps resized from the 2K source.
- Central Tokyo architectural and surface materials from [Poly Haven](https://polyhaven.com/textures), [CC0 1.0](https://polyhaven.com/license) (resized to 512px WebP): [Japanese Stone Wall](https://polyhaven.com/a/japanese_stone_wall) (`assets/tokyo-stone.webp`), [Precast Concrete Wall](https://polyhaven.com/a/precast_concrete_wall) (`assets/tokyo-concrete.webp`), [Long White Tiles](https://polyhaven.com/a/long_white_tiles) (`assets/tokyo-tile.webp`), [Red Brick 03](https://polyhaven.com/a/red_brick_03) (`assets/tokyo-brick.webp`), [Grey Roof Tiles 02](https://polyhaven.com/a/grey_roof_tiles_02) (`assets/tokyo-roof.webp`), [Rectangular Facade Tiles](https://polyhaven.com/a/rectangular_facade_tiles) (`assets/tokyo-facade.webp`), and [Pavement 03](https://polyhaven.com/a/pavement_03) (`assets/tokyo-paver.webp`).
- [Ginkgo-Baum détouré.png](https://commons.wikimedia.org/wiki/File:Ginkgo-Baum_d%C3%A9tour%C3%A9.png) by O.Taris, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) (ground edge trimmed and converted to 512px WebP as `assets/tokyo-ginkgo.webp`).
- The track selection art and the tree, pit, hotel, skyline facade and Alpine panorama textures are generated artwork.
- Three.js r170 with GLTFLoader and BufferGeometryUtils, [MIT](vendor/LICENSE). The vendored modules use local imports.
- meshoptimizer decoder by Arseny Kapoulkine, [MIT](vendor/meshoptimizer-LICENSE.md).
- Barlow and Barlow Condensed, [SIL Open Font License](art/OFL.txt) and [condensed font license](art/OFL-condensed.txt).
