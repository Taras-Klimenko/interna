# Сторонние ассеты

| Что | Автор | Лицензия | Где в проекте |
|---|---|---|---|
| Universal Base Characters (Standard) | [Quaternius](https://quaternius.com/packs/universalbasecharacters.html) | CC0 1.0 | `apps/client/public/models/characters/body-*.glb`, `hair/*.glb` |
| Universal Animation Library (Standard) | [Quaternius](https://quaternius.com/packs/universalanimationlibrary.html) | CC0 1.0 | `apps/client/public/models/characters/animations-ual1.glb` |
| Universal Animation Library 2 (Standard) | [Quaternius](https://quaternius.com/packs/universalanimationlibrary2.html) | CC0 1.0 | `apps/client/public/models/characters/animations-ual2.glb` |
| Ultimate House Interior Pack (June 2020) | [Quaternius](https://quaternius.com/packs/ultimatehomeinterior.html) | CC0 1.0 | `apps/client/public/models/furniture/*.glb` |
| Stylized Nature MegaKit (Standard, July 2024) | [Quaternius](https://quaternius.com/packs/stylizednaturemegakit.html) | CC0 1.0 | `apps/client/public/models/nature/nature.glb` |
| Ascending Stairs, Descending Stairs | [Mixamo](https://www.mixamo.com) (Adobe) | условия Adobe: можно использовать в своих проектах, нельзя распространять сами файлы анимаций отдельно | `apps/client/public/models/characters/animations-stairs.glb` (перенесены на скелет Quaternius) |

Указывать авторство по CC0 не обязательно, но это вежливо.

## Как пересобрать

Персонажи:

1. Положить архивы `[Standard].zip` в `assets/source/characters/`.
2. Распаковать каждый в свою папку: `_unpacked/base`, `_unpacked/ual1`, `_unpacked/ual2`.
3. `pnpm assets:characters`

Мебель:

1. Положить `Ultimate House Interior Pack - June 2020.zip` в `assets/source/furniture/`.
2. Распаковать из него папку `OBJ` в `assets/source/furniture/_unpacked/OBJ`.
3. `pnpm assets:furniture`. Скрипт пишет GLB в `apps/client/public/models/furniture/` и размеры в `apps/client/src/catalog/furniture.generated.json`.
   Какие модели брать, задаётся списком `MODELS` в `assets/scripts/build-furniture.mjs`.

Природа (прогулка по полю):

1. Положить `Stylized Nature MegaKit[Standard].zip` в `assets/source/nature/`.
2. Распаковать из него папку `glTF` в `assets/source/nature/_unpacked/glTF`.
3. `pnpm assets:nature`. Скрипт собирает выбранные модели в один `apps/client/public/models/nature/nature.glb` (общие текстуры — один раз, в WebP) и пишет их размеры в `apps/client/src/field/nature.generated.json`.
   - Какие модели брать и с каким масштабом, задаётся списком `MODELS` в `assets/scripts/build-nature.mjs`.
   - Цвет вершин (`COLOR_0`, данные для шейдера ветра из набора) скрипт удаляет: three.js умножал бы на него прозрачность, и листва отсекалась бы целиком.

Лестница (анимации Mixamo):

1. На mixamo.com скачать *Ascending Stairs* и *Descending Stairs*: FBX Binary, Without Skin, 30 fps. Подъём — с «In Place». Спуск — **без** «In Place»: у Mixamo он сломан (таз опускается, а ступни весь цикл на полу), и скрипт чинит его через IK, а для этого ему нужно движение вперёд — по нему видно, над какой ступенькой ступня. Движение вперёд и вниз из клипа скрипт потом убирает сам. Варианты с бегом (*Descending Stairs* running) не нужны.
2. Положить их в `assets/source/characters/mixamo/` (в git эта папка не попадает).
3. `pnpm assets:stairs`. Скрипт переносит движение на скелет Quaternius и пишет `apps/client/public/models/characters/animations-stairs.glb` (клипы `Stairs_Up_Loop`, `Stairs_Down_Loop`) и длительность и подъём цикла в `apps/client/src/character/stairs.generated.json`.

Архивы и распакованные файлы в git не попадают (см. `.gitignore`), только собранные GLB.
