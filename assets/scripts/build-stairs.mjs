// Переносит анимации лестницы с Mixamo на скелет персонажей Quaternius (кости как у Unreal: pelvis, thigh_l…).
//
// Запуск: pnpm assets:stairs
//
// Вход: assets/source/characters/mixamo/Ascending Stairs.fbx и Descending Stairs.fbx
// (Mixamo: FBX Binary, Without Skin, 30 fps). Файлы Mixamo в репозиторий не кладём — только результат.
// Спуск у Mixamo сломан (ступни весь цикл на полу), его чиним через IK — см. stairsIK; для этого нужен вариант
// без «In Place». Клип, который так и не замкнулся в цикл, скрипт пропускает — на этом участке персонаж идёт
// обычной ходьбой.
// Выход: apps/client/public/models/characters/animations-stairs.glb (клипы Stairs_Up_Loop, Stairs_Down_Loop)
// и apps/client/src/character/stairs.generated.json — длительность цикла и сколько он поднимает (метры).
//
// Как переносим: для каждой кости берём, на сколько она повернулась в мире относительно своей позы покоя
// у Mixamo, и поворачиваем на столько же нашу кость от её позы покоя. Позы покоя у скелетов разные (Т-поза
// у Mixamo, своя у Quaternius), поэтому сначала направление каждой нашей кости в покое доворачиваем до
// направления той же кости у Mixamo. Таз ещё и сдвигается: качание вверх-вниз остаётся в клипе, а сам
// подъём по ступеням убираем — персонажа вверх двигает игра.

import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const THREE_DIR = path.join(ROOT, 'apps/client/node_modules/three');
const SRC = path.join(ROOT, 'assets/source/characters/mixamo');
const BODY = path.join(ROOT, 'apps/client/public/models/characters/body-female.glb');
const OUT = path.join(ROOT, 'apps/client/public/models/characters/animations-stairs.glb');
const OUT_INFO = path.join(ROOT, 'apps/client/src/character/stairs.generated.json');

const THREE = await import(pathToFileURL(path.join(THREE_DIR, 'build/three.module.js')).href);
const { FBXLoader } = await import(pathToFileURL(path.join(THREE_DIR, 'examples/jsm/loaders/FBXLoader.js')).href);
const { Object3D, Quaternion, Vector3 } = THREE;

const CLIPS = [
  // Подъём без IK: ступни в клипе чуть ниже проступи и носком в подступенок — поднимаем и отодвигаем назад всё тело (м).
  { file: 'Ascending Stairs.fbx', name: 'Stairs_Up_Loop', nudge: { up: 0.025, back: 0.05 } },
  // У всех спусков Mixamo ступни весь цикл на нулевой высоте (таз опускается, ноги шагают по ровному) — чиним
  // через IK, см. stairsIK. Нужен вариант с движением вперёд (без «In Place»): по нему видно, над какой ступенькой ступня.
  { file: 'Descending Stairs.fbx', name: 'Stairs_Down_Loop', repair: true },
];

/** Ступенью под ступнёй считаем ту, что под точкой на столько проступей позади: пятка позади щиколотки, а наша
 * ступня в переносе чуть отстаёт от ступни Mixamo — так она опускается, только пройдя кромку. */
const CLEAR = 0.15;
/** Пятка — на столько проступей позади щиколотки (её ступенька — та, что под этой точкой). */
const HEEL = 0.2;
/** Сколько раз сглаживать высоту ступни по кадрам (см. stairsIK). */
const SOFTEN = 3;
/** Ступени в игре (как в apps/client/src/scene/StairsModel.tsx): подступенок — высота этажа / 12, проступь. */
const GAME_STEP = { rise: 2.8 / 12, run: 0.25 };
/** На сколько (м) ступни на спуске выше, чем в позе покоя над полом: подошва нашей модели чуть ниже костей. */
const FOOT_LIFT = 0.015;
/** Насколько (см, в единицах Mixamo) приподнять ступню в середине переноса на ступень ниже. */
const SWING = 12;
/** Где на проступи встаёт подушечка ступни при спуске: доля проступи от её середины к краю (носку ступени). */
const BALL_ON_TREAD = 0.22;

/**
 * Ставит щиколотку (foot) в target, доворачивая бедро (hip) и голень (knee) в той же плоскости колена; ступня
 * сохраняет поворот в мире. Возвращает, на сколько не дотянулась.
 */
function twoBoneIK(hip, knee, foot, target) {
  const H = worldPos(hip);
  const K = worldPos(knee);
  const A = worldPos(foot);
  const footQuat = worldQuat(foot);
  const upper = K.distanceTo(H);
  const lower = A.distanceTo(K);
  const reach = target.distanceTo(H);
  const d = Math.min(Math.max(reach, Math.abs(upper - lower) + 1e-3), (upper + lower) * 0.999);
  const u = target.clone().sub(H).normalize();
  const pole = K.clone().sub(H);
  pole.addScaledVector(u, -pole.dot(u)).normalize();
  const angle = Math.acos(Math.min(1, Math.max(-1, (upper * upper + d * d - lower * lower) / (2 * upper * d))));
  const knee2 = H.clone()
    .addScaledVector(u, Math.cos(angle) * upper)
    .addScaledVector(pole, Math.sin(angle) * upper);
  const ankle2 = H.clone().addScaledVector(u, d);
  setWorldQuat(hip, new Quaternion().setFromUnitVectors(K.clone().sub(H).normalize(), knee2.clone().sub(H).normalize()).multiply(worldQuat(hip)));
  const kneeNow = worldPos(knee);
  const ankleNow = worldPos(foot);
  setWorldQuat(
    knee,
    new Quaternion().setFromUnitVectors(ankleNow.sub(kneeNow).normalize(), ankle2.clone().sub(knee2).normalize()).multiply(worldQuat(knee)),
  );
  setWorldQuat(foot, footQuat);
  return reach - d;
}

const setWorldQuat = (object, quat) => {
  const parent = object.parent ? object.parent.getWorldQuaternion(new Quaternion()) : new Quaternion();
  object.quaternion.copy(parent.invert().multiply(quat));
  object.updateMatrixWorld(true);
};

/**
 * Починка спуска: ступни опускаются на ступеньки, над которыми стоят. Ступени — воображаемые, такие же, как в игре
 * относительно таза: два шага за цикл, проступь — половина пути таза вперёд, подступенок — половина спуска таза; в начале
 * цикла таз над серединой проступи (как персонаж в игре над верхней ступенью). Опорная ступня стоит на ступени под
 * ней; переносимая идёт плавной дугой со ступени на ступень через одну, не опускаясь ниже ступени под щиколоткой и под
 * подушечкой; высота шага из клипа сохраняется. Ногу доворачиваем двумя костями (бедро, голень) в той же плоскости
 * колена, ступня сохраняет наклон.
 */
function stairsIK(source, frames, rise, drift, applyRaw, hipsAtStart) {
  const tread = drift.length() / 2;
  const riser = rise / 2;
  const forward = drift.clone().normalize();
  const unique = frames - 1;
  // В начале цикла таз над серединой проступи (кадры уже сдвинуты так, см. phase).
  applyRaw(0);
  const start = worldPos(source('Hips'));
  // В исходнике таз за цикл опускается, а ступни остаются на полу: в сдвинутом первом кадре таз уже ниже, чем в
  // начале исходника. Ступени опускаем вместе с ним — иначе персонаж шёл бы вприсядку.
  const base = start.y - hipsAtStart.y;
  const along = (point) => point.clone().sub(start).dot(forward) / tread;
  /** Ступень под точкой: 0 — та, над серединой которой таз в начале цикла, дальше вниз — 1, 2… */
  const treadAt = (u) => Math.floor(u + 0.5);
  const legs = ['Left', 'Right'].map((side) => ['UpLeg', 'Leg', 'Foot', 'ToeBase'].map((part) => source(`${side}${part}`)));

  // Ступни в исходнике (без опускания всего кадра): в исходнике они всегда на полу y = 0.
  const raw = legs.map(() => []);
  for (let i = 0; i < frames; i++) {
    const shift = applyRaw(i);
    legs.forEach(([, , foot, toe], leg) => {
      const ankle = worldPos(foot);
      const ball = worldPos(toe);
      raw[leg].push({
        ankle: along(ankle),
        ball: along(ball),
        ankleY: ankle.y - shift,
        ballY: ball.y - shift,
        flat: ball.setY(0),
      });
    });
  }
  // Сколько ступеней вниз должна опуститься ступня в каждом кадре (без ограничения ступенями) и насколько её
  // приподнять в переносе: в исходнике переносимая ступня идёт над самым полом.
  const lifts = raw.map(() => new Array(frames).fill(0));
  const steps = raw.map((frame, leg) => {
    const still = Array.from({ length: unique }, (_, i) => frame[i].flat.distanceTo(frame[i + 1].flat) < 0.6);
    const mid = (i) => (frame[i].ankle + frame[i].ball) / 2;
    const out = new Array(unique);
    // Опора: ступень под серединой ступни.
    for (let i = 0; i < unique; i++) if (still[i]) out[i] = treadAt(mid(i));
    // Перенос: от ступени, с которой ушла, к той, на которую встанет, — плавно по времени: вперёд ступня у Mixamo
    // выносится быстро и потом почти стоит, и по пройденному пути она опускалась бы рывком в самом конце. Подъём над
    // ступенями (sin²) и опускание (smoothstep) к касанию замедляются до нуля.
    for (let i = 0; i < unique; i++) {
      if (!still[i] || still[(i + 1) % unique]) continue;
      let end = i + 1;
      while (!still[end % unique]) end++;
      const wrap = (k) => (k >= unique ? 2 : 0);
      const a = out[i];
      const b = out[end % unique] + wrap(end);
      for (let k = i + 1; k < end; k++) {
        const t = (k - i) / (end - i);
        out[k % unique] = a + (b - a) * t * t * (3 - 2 * t) - wrap(k);
        lifts[leg][k % unique] = SWING * Math.sin(Math.PI * t) ** 2;
      }
    }
    return out;
  });
  // Высота щиколотки и подушечки над полом, когда ступня стоит.
  const rest = raw.map((frame, leg) => {
    const stance = frame.filter((_, i) => i < unique && steps[leg][i] === treadAt((frame[i].ankle + frame[i].ball) / 2));
    const median = (list) => list.sort((x, y) => x - y)[Math.floor(list.length / 2)];
    return {
      ankle: median(stance.map((f) => f.ankleY)),
      ball: median(stance.map((f) => f.ballY)),
    };
  });
  /** На сколько поднять щиколотку в кадре i (без общего подъёма ступеней lift). Ступенью под ступнёй считаем ту, что
   * под точкой на CLEAR проступи позади: пятка позади щиколотки, а наша ступня в переносе чуть отстаёт от ступни
   * Mixamo — так она опускается, только пройдя кромку. */
  const MARGIN = 1;
  const rises = raw.map((frame, leg) => {
    // Нижняя граница для щиколотки в кадре: пятка и подушечка не ниже ступеней под ними.
    const floor = frame.map((f, i) => {
      // В переносе — с запасом: у нашего скелета ступня в переносе ниже, чем у Mixamo.
      const margin = MARGIN + (5 * lifts[leg][i % unique]) / SWING;
      const heel = base + treadAt(f.ankle - HEEL) * riser + rest[leg].ankle + margin;
      const ball = base + treadAt(f.ball - CLEAR) * riser + rest[leg].ball + margin - (f.ballY - f.ankleY);
      return Math.max(heel, ball);
    });
    const y = frame.map((f, i) => {
      const drop = i < unique ? steps[leg][i] : steps[leg][0] + 2;
      return Math.max(floor[i], f.ankleY + base + drop * riser + lifts[leg][i % unique]);
    });
    // Опускание на ступень сглаживаем по кадрам: пройдя кромку, ступня опускалась бы за кадр на целую ступень.
    // Сглаживание только поднимает ступню над этой границей — так она мягче, на пару кадров позже встаёт на ступень.
    // Кадры по кругу (последний — это первый следующего цикла, на две ступени ниже).
    const cyclic = (i) => (i < 0 ? y[i + unique] - rise : i > unique ? y[i - unique] + rise : y[i]);
    for (let pass = 0; pass < SOFTEN; pass++) {
      const next = y.map((value, i) => Math.max(floor[i], 0.25 * cyclic(i - 1) + 0.5 * value + 0.25 * cyclic(i + 1)));
      y.splice(0, y.length, ...next);
      y[unique] = y[0] + rise;
    }
    return frame.map((f, i) => y[i] - f.ankleY);
  });

  const stats = { frames: 0, short: 0, lift: 0 };
  // Насколько поднять ступени относительно таза, чтобы нога везде дотягивалась. На столько же ниже в игре идёт тело
  // (см. pelvis).
  const samples = [];
  for (let i = 0; i < frames; i++) {
    const shift = applyRaw(i);
    legs.forEach(([hip, knee, foot], leg) => {
      const H = worldPos(hip);
      const A = worldPos(foot);
      samples.push({
        H,
        A,
        drop: rises[leg][i] - shift,
        length: (worldPos(knee).distanceTo(H) + A.distanceTo(worldPos(knee))) * 0.999,
      });
    });
  }
  const shortfall = (lift) =>
    Math.max(
      ...samples.map(
        ({ H, A, drop, length }) =>
          A.clone()
            .add(new Vector3(0, drop + lift, 0))
            .distanceTo(H) - length,
      ),
    );
  while (stats.lift < 40 && shortfall(stats.lift) > 0.5) stats.lift += 0.5;
  return {
    stats,
    /** Таз в первом кадре: над серединой проступи — там, где в игре персонаж, когда клип начинается. */
    start,
    /** Насколько ступени ниже пола исходника (см. выше). */
    base,
    /** i — кадр, shift — насколько он уже опущен целиком (кадры следующего цикла): ступни в нём уже ниже на столько. */
    /** Куда IK поставила щиколотки в последнем кадре (мир Mixamo). */
    planned: legs.map(() => new Vector3()),
    restAnkle: rest.map((r) => r.ankle),
    tread,
    riser,
    forward,
    /** i — кадр, shift — насколько он уже опущен целиком (кадры следующего цикла): ступни в нём уже ниже на столько. */
    apply(i, shift) {
      legs.forEach(([hip, knee, foot], leg) => {
        const target = worldPos(foot).add(new Vector3(0, rises[leg][i] - shift + stats.lift, 0));
        this.planned[leg].copy(target);
        stats.frames++;
        stats.short = Math.max(stats.short, twoBoneIK(hip, knee, foot, target));
      });
    },
  };
}

// Наша кость → кость Mixamo (без префикса mixamorig).
const MAP = {
  pelvis: 'Hips',
  spine_01: 'Spine',
  spine_02: 'Spine1',
  spine_03: 'Spine2',
  neck_01: 'Neck',
  Head: 'Head',
};
for (const [side, Side] of [
  ['l', 'Left'],
  ['r', 'Right'],
]) {
  Object.assign(MAP, {
    [`clavicle_${side}`]: `${Side}Shoulder`,
    [`upperarm_${side}`]: `${Side}Arm`,
    [`lowerarm_${side}`]: `${Side}ForeArm`,
    [`hand_${side}`]: `${Side}Hand`,
    [`thigh_${side}`]: `${Side}UpLeg`,
    [`calf_${side}`]: `${Side}Leg`,
    [`foot_${side}`]: `${Side}Foot`,
    [`ball_${side}`]: `${Side}ToeBase`,
  });
  for (const [finger, Finger] of [
    ['thumb', 'Thumb'],
    ['index', 'Index'],
    ['middle', 'Middle'],
    ['ring', 'Ring'],
    ['pinky', 'Pinky'],
  ]) {
    for (let i = 1; i <= 3; i++) MAP[`${finger}_0${i}_${side}`] = `${Side}Hand${Finger}${i}`;
  }
}

// По какой дочерней кости считать направление кости (у пальцев — следующая фаланга).
const AIM = {
  pelvis: 'spine_01',
  spine_01: 'spine_02',
  spine_02: 'spine_03',
  spine_03: 'neck_01',
  neck_01: 'Head',
};
for (const side of ['l', 'r']) {
  Object.assign(AIM, {
    [`clavicle_${side}`]: `upperarm_${side}`,
    [`upperarm_${side}`]: `lowerarm_${side}`,
    [`lowerarm_${side}`]: `hand_${side}`,
    [`hand_${side}`]: `middle_01_${side}`,
    [`thigh_${side}`]: `calf_${side}`,
    [`calf_${side}`]: `foot_${side}`,
    [`foot_${side}`]: `ball_${side}`,
  });
  for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    AIM[`${finger}_01_${side}`] = `${finger}_02_${side}`;
    AIM[`${finger}_02_${side}`] = `${finger}_03_${side}`;
  }
}

// --- Наш скелет: узлы тела в позе покоя.
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptDecoder.ready;
io.registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const body = await io.read(BODY);
const target = new Map();
const targetRoots = [];
function buildTarget(node, parent) {
  const object = new Object3D();
  object.name = node.getName();
  object.position.fromArray(node.getTranslation());
  object.quaternion.fromArray(node.getRotation());
  object.scale.fromArray(node.getScale());
  if (parent) parent.add(object);
  else targetRoots.push(object);
  target.set(object.name, { object, source: node });
  for (const child of node.listChildren()) buildTarget(child, object);
}
for (const node of body.getRoot().listScenes()[0].listChildren()) buildTarget(node, null);
for (const root of targetRoots) root.updateMatrixWorld(true);

const worldQuat = (object) => object.getWorldQuaternion(new Quaternion());
const worldPos = (object) => object.getWorldPosition(new Vector3());
const targetRest = new Map(
  [...target].map(([name, { object }]) => [
    name,
    {
      quat: worldQuat(object),
      pos: worldPos(object),
      local: object.quaternion.clone(),
      localPos: object.position.clone(),
    },
  ]),
);

// Обход костей сверху вниз: родитель раньше детей.
const order = [];
(function walk(objects) {
  for (const object of objects) {
    order.push(object);
    walk(object.children);
  }
})(targetRoots);

const info = {};
const out = new Document();
const buffer = out.createBuffer();
const outScene = out.createScene();
const outNodes = new Map();
function copyNode(node, parent) {
  const copy = out.createNode(node.getName()).setTranslation(node.getTranslation()).setRotation(node.getRotation()).setScale(node.getScale());
  if (parent) parent.addChild(copy);
  else outScene.addChild(copy);
  outNodes.set(node.getName(), copy);
  for (const child of node.listChildren()) copyNode(child, copy);
}
for (const node of body.getRoot().listScenes()[0].listChildren()) copyNode(node, null);

for (const { file, name, repair, nudge } of CLIPS) {
  const exists = await access(path.join(SRC, file)).then(
    () => true,
    () => false,
  );
  if (!exists) {
    console.warn(`${name}: нет ${file} — пропускаю (персонаж будет идти обычной ходьбой)`);
    continue;
  }
  const raw = await readFile(path.join(SRC, file));
  const fbx = new FBXLoader().parse(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), '');
  fbx.updateMatrixWorld(true);
  const source = (bone) => fbx.getObjectByName(`mixamorig${bone}`);
  const sourceRest = new Map();
  fbx.traverse((object) => {
    if (object.isBone)
      sourceRest.set(object.name, {
        quat: worldQuat(object),
        pos: worldPos(object),
        local: object.quaternion.clone(),
        localPos: object.position.clone(),
      });
  });

  // Доворот покоя: направление нашей кости → направление той же кости у Mixamo (в мире).
  const align = new Map();
  for (const object of order) {
    const bone = MAP[object.name];
    if (!bone) continue;
    const aim = AIM[object.name];
    if (aim && MAP[aim] && target.has(aim) && source(MAP[aim])) {
      const from = targetRest.get(aim).pos.clone().sub(targetRest.get(object.name).pos).normalize();
      const to = sourceRest
        .get(`mixamorig${MAP[aim]}`)
        .pos.clone()
        .sub(sourceRest.get(`mixamorig${bone}`).pos)
        .normalize();
      align.set(object.name, new Quaternion().setFromUnitVectors(from, to));
    } else {
      // Кончики (голова, носок, последние фаланги) не доворачиваем: в покое у обоих скелетов лицо и носок смотрят
      // вперёд, а доворот шеи, переданный голове, задирал подбородок.
      align.set(object.name, new Quaternion());
    }
  }

  const clip = fbx.animations[0];
  const tracks = new Map(clip.tracks.map((track) => [track.name, track]));
  const hipsTrack = tracks.get('mixamorigHips.position');
  const times = Array.from(hipsTrack.times);
  const frames = times.length;
  const duration = times[frames - 1] - times[0];

  // Высота таза в покое: у нас (метры) и у Mixamo (сантиметры) — отсюда масштаб сдвигов.
  const scale = targetRest.get('pelvis').pos.y / sourceRest.get('mixamorigHips').pos.y;
  const hipsWorld = (i) => new Vector3().fromArray(hipsTrack.values, i * 3).applyMatrix4(source('Hips').parent.matrixWorld);
  const rise = hipsWorld(frames - 1).y - hipsWorld(0).y;
  // Горизонтальный сдвиг таза за цикл (если клип скачан не «In Place») — его тоже убираем: вперёд двигает игра.
  const drift = hipsWorld(frames - 1)
    .sub(hipsWorld(0))
    .setY(0);

  if (repair && drift.length() < 10) {
    console.warn(`${name}: для починки нужен клип с движением вперёд (без «In Place») — пропускаю`);
    continue;
  }
  // Починенный спуск начнём с середины исходника (см. phase), и его шов окажется внутри клипа — поэтому исходник
  // замыкаем в цикл заранее: последний кадр — как первый (повороты костей; таз и так дальше на путь за цикл). Ноги
  // не трогаем: в исходнике ступни на полу, а таз опускается, так что поза ног в начале и в конце разная — их всё
  // равно ставит IK, и у неё шва нет. У остальных клипов шов сглаживаем уже на нашем скелете (см. SEAM).
  const unique = frames - 1;
  const seam = Math.min(8, Math.floor(frames / 3));
  const legBone = /(UpLeg|Leg|Foot|Toe)/;
  for (const [trackName, track] of repair ? tracks : []) {
    if (!trackName.endsWith('.quaternion') || legBone.test(trackName)) continue;
    const first = new Quaternion().fromArray(track.values, 0);
    const last = new Quaternion().fromArray(track.values, unique * 4);
    if (first.dot(last) < 0) first.set(-first.x, -first.y, -first.z, -first.w);
    const delta = last.clone().invert().multiply(first);
    for (let k = 1; k <= seam; k++) {
      const i = unique - seam + k;
      const w = k / seam;
      new Quaternion()
        .fromArray(track.values, i * 4)
        .multiply(new Quaternion().slerp(delta, w * w * (3 - 2 * w)))
        .toArray(track.values, i * 4);
    }
  }

  // Сдвиг фазы (в кадрах): с какого кадра исходника начинается цикл. Для починенного спуска — так, чтобы в начале
  // таз был над серединой проступи, а ступни вставали ближе к краю ступени (иначе пятка уходит в подступенок выше).
  let phase = 0;
  const hips = source('Hips');
  const applyRaw = (i) => {
    const j = i + phase;
    const wrapped = j > unique;
    const k = wrapped ? j - unique : j;
    for (const [trackName, track] of tracks) {
      const [boneName, property] = trackName.split('.');
      const bone = fbx.getObjectByName(boneName);
      if (!bone) continue;
      if (property === 'quaternion') bone.quaternion.fromArray(track.values, k * 4);
      if (property === 'position') bone.position.fromArray(track.values, k * 3);
    }
    // Следующий цикл — дальше и ниже на путь таза за цикл.
    if (wrapped)
      hips.position.copy(
        hips.parent.worldToLocal(
          hipsWorld(k)
            .add(drift)
            .add(new Vector3(0, rise, 0)),
        ),
      );
    fbx.updateMatrixWorld(true);
    return wrapped ? rise : 0;
  };
  if (repair) {
    // Где встают ступни (подушечка не движется) — относительно середины проступи под ней, в долях проступи.
    const tread = drift.length() / 2;
    const forward = drift.clone().normalize();
    applyRaw(0);
    const origin = worldPos(hips);
    let sx = 0;
    let sy = 0;
    const previous = {};
    for (let i = 0; i <= unique; i++) {
      applyRaw(i);
      for (const side of ['Left', 'Right']) {
        const ball = worldPos(source(`${side}ToeBase`)).setY(0);
        if (previous[side] && previous[side].distanceTo(ball) < 0.6) {
          const angle = (ball.clone().sub(origin).dot(forward) / tread) * Math.PI * 2;
          sx += Math.cos(angle);
          sy += Math.sin(angle);
        }
        previous[side] = ball;
      }
    }
    const ball = Math.atan2(sy, sx) / (Math.PI * 2);
    // Начало цикла сдвигаем на столько кадров, чтобы подушечка была на BALL_ON_TREAD впереди середины проступи
    // (сдвиг начала вперёд на кадр отодвигает сетку ступеней вперёд на путь таза за кадр).
    const perFrame = drift.length() / unique / tread;
    phase = ((Math.round((ball - BALL_ON_TREAD) / perFrame) % unique) + unique) % unique;
  }
  const ik = repair ? stairsIK(source, frames, rise, drift, applyRaw, hipsWorld(0)) : null;
  const applyFrame = (i) => {
    const shift = applyRaw(i);
    ik?.apply(i, shift);
  };

  // Клип должен замыкаться в цикл: в конце ступни относительно таза там же, где в начале (шаги — вместе с тазом).
  // Например, «Descending Stairs» с «In Place» не замыкается: таз опускается, а носки остаются на нуле —
  // персонаж приседает весь цикл и выпрямляется рывком.
  const feet = (i) => {
    applyFrame(i);
    const hips = worldPos(source('Hips'));
    return ['LeftFoot', 'RightFoot'].map((bone) => worldPos(source(bone)).sub(hips));
  };
  const [startFeet, endFeet] = [feet(0), feet(frames - 1)];
  const gap = Math.max(...startFeet.map((foot, k) => foot.distanceTo(endFeet[k])));
  if (gap > 8) {
    console.warn(`${name}: клип не замыкается в цикл (ступни в конце сдвинуты на ${gap.toFixed(0)} см от начала) — пропускаю`);
    continue;
  }

  const rotations = new Map([...outNodes.keys()].filter((n) => MAP[n]).map((n) => [n, []]));
  const pelvisPositions = [];
  let targetShort = 0;
  let footTurn = 0;
  for (let i = 0; i < frames; i++) {
    applyFrame(i);

    // Наш скелет: сверху вниз, каждая кость — от уже посчитанного родителя.
    for (const object of order) {
      const rest = targetRest.get(object.name);
      const bone = MAP[object.name] && source(MAP[object.name]);
      if (bone) {
        const restSource = sourceRest.get(bone.name);
        const delta = worldQuat(bone).multiply(restSource.quat.clone().invert());
        const want = delta.multiply(align.get(object.name)).multiply(rest.quat);
        const parentWorld = object.parent ? worldQuat(object.parent) : new Quaternion();
        object.quaternion.copy(parentWorld.invert().multiply(want));
      } else {
        object.quaternion.copy(rest.local);
      }
      if (object.name === 'pelvis') {
        // Качание таза — как у Mixamo, только без общего подъёма за цикл.
        const offset = worldPos(bone).sub(sourceRest.get(bone.name).pos);
        const progress = (times[i] - times[0]) / duration;
        offset.y -= rise * progress;
        offset.addScaledVector(drift, -progress);
        if (ik) {
          offset.y -= ik.stats.lift + ik.base;
          // В игре в начале клипа персонаж над серединой проступи — туда же ставим таз первого (сдвинутого) кадра.
          const home = sourceRest.get(bone.name).pos;
          offset.x -= ik.start.x - home.x;
          offset.z -= ik.start.z - home.z;
        }
        const want = rest.pos.clone().addScaledVector(offset, scale);
        object.position.copy(object.parent ? object.parent.worldToLocal(want) : want);
      }
      // Обновляет и детей, но их повороты всё равно перезапишем, когда до них дойдёт очередь.
      object.updateMatrixWorld(false);
    }
    if (ik) {
      // Второй проход IK — уже на нашем скелете и по игровым ступеням: при том же сгибе колена наша нога (другие
      // пропорции) ставит ступню на несколько сантиметров иначе, чем нога Mixamo. Щиколотку ставим туда, куда её
      // поставила первая IK, переведя из ступеней Mixamo в игровые: вперёд — в проступях, вниз — в подступенках.
      // Координаты — относительно персонажа, а он за цикл проходит две ступени вперёд и вниз.
      for (const root of targetRoots) root.updateMatrixWorld(true);
      const progress = i / (frames - 1);
      ['l', 'r'].forEach((side, leg) => {
        const planned = ik.planned[leg];
        const steps = planned.clone().sub(ik.start).dot(ik.forward) / ik.tread;
        const height = (planned.y - (ik.base + ik.stats.lift + ik.restAnkle[leg])) / -ik.riser;
        const foot = target.get(`foot_${side}`).object;
        const goal = worldPos(foot);
        goal.y = targetRest.get(`foot_${side}`).pos.y + FOOT_LIFT + (height + 2 * progress) * GAME_STEP.rise;
        goal.z = (steps - 2 * progress) * GAME_STEP.run;
        const short = twoBoneIK(target.get(`thigh_${side}`).object, target.get(`calf_${side}`).object, foot, goal);
        targetShort = Math.max(targetShort, short);
        // Ступня в клипе наклонена носком вниз, а наша длиннее — подушечка ушла бы в ступень: доворачиваем ступню
        // вокруг щиколотки, пока подушечка не встанет на проступь.
        const ankle = worldPos(foot);
        const ball = worldPos(target.get(`ball_${side}`).object);
        const tread = Math.floor(ball.z / GAME_STEP.run + 2 * progress - CLEAR + 0.5);
        const top = (2 * progress - tread) * GAME_STEP.rise;
        const deficit = top + targetRest.get(`ball_${side}`).pos.y + FOOT_LIFT - ball.y;
        if (deficit > 0) {
          const toe = ball.clone().sub(ankle);
          const axis = toe
            .clone()
            .cross(new Vector3(0, 1, 0))
            .normalize();
          const angle = Math.asin(Math.min(1, deficit / toe.length()));
          setWorldQuat(foot, new Quaternion().setFromAxisAngle(axis, angle).multiply(worldQuat(foot)));
          footTurn = Math.max(footTurn, (angle * 180) / Math.PI);
        }
      });
    }
    for (const [boneName, list] of rotations) {
      const q = target.get(boneName).object.quaternion;
      const prev = list.at(-1);
      // Без перескоков знака: соседние кадры поворачиваются короткой дорогой.
      if (prev && prev.dot(q) < 0) list.push(new Quaternion(-q.x, -q.y, -q.z, -q.w));
      else list.push(q.clone());
    }
    pelvisPositions.push(target.get('pelvis').object.position.clone());
  }
  if (ik)
    console.log(
      `${name}: на нашем скелете ступни поставлены по игровым ступеням, недотяг до ${(targetShort * 100).toFixed(1)} см, ступня довёрнута до ${footTurn.toFixed(0)}°`,
    );

  // Шов цикла: последний кадр должен совпасть с первым (клип повторяется). Расхождение (у Mixamo бывает несколько
  // сантиметров, у починенного спуска — больше) раскладываем на последние SEAM кадров.
  const SEAM = Math.min(8, Math.floor(frames / 3));
  for (const list of rotations.values()) {
    const first = list[0];
    const last = list[frames - 1];
    const delta = last
      .clone()
      .invert()
      .multiply(first.dot(last) < 0 ? new Quaternion(-first.x, -first.y, -first.z, -first.w) : first);
    for (let k = 1; k <= SEAM; k++) {
      const i = frames - 1 - SEAM + k;
      const w = k / SEAM;
      list[i] = list[i].clone().multiply(new Quaternion().slerp(delta, w * w * (3 - 2 * w)));
    }
  }
  if (nudge) {
    const parent = target.get('pelvis').object.parent;
    const by = new Vector3(0, nudge.up, -nudge.back);
    for (const p of pelvisPositions) p.copy(parent.worldToLocal(parent.localToWorld(p.clone()).add(by)));
  }
  {
    const shift = pelvisPositions[0].clone().sub(pelvisPositions[frames - 1]);
    for (let k = 1; k <= SEAM; k++) {
      const w = k / SEAM;
      pelvisPositions[frames - 1 - SEAM + k].addScaledVector(shift, w * w * (3 - 2 * w));
    }
  }

  // В GLB.
  const timeAccessor = out
    .createAccessor()
    .setType('SCALAR')
    .setArray(new Float32Array(times.map((t) => t - times[0])))
    .setBuffer(buffer);
  const animation = out.createAnimation(name);
  for (const [boneName, list] of rotations) {
    const values = new Float32Array(list.length * 4);
    list.forEach((q, i) => q.toArray(values, i * 4));
    const sampler = out
      .createAnimationSampler()
      .setInput(timeAccessor)
      .setOutput(out.createAccessor().setType('VEC4').setArray(values).setBuffer(buffer))
      .setInterpolation('LINEAR');
    animation
      .addSampler(sampler)
      .addChannel(out.createAnimationChannel().setTargetNode(outNodes.get(boneName)).setTargetPath('rotation').setSampler(sampler));
  }
  {
    const values = new Float32Array(pelvisPositions.length * 3);
    pelvisPositions.forEach((p, i) => p.toArray(values, i * 3));
    const sampler = out
      .createAnimationSampler()
      .setInput(timeAccessor)
      .setOutput(out.createAccessor().setType('VEC3').setArray(values).setBuffer(buffer))
      .setInterpolation('LINEAR');
    animation
      .addSampler(sampler)
      .addChannel(out.createAnimationChannel().setTargetNode(outNodes.get('pelvis')).setTargetPath('translation').setSampler(sampler));
  }

  if (ik)
    console.log(
      `${name}: начало цикла сдвинуто на ${phase} кадр(ов), ступени ниже на ${(-ik.base).toFixed(0)} см; починен через IK; ступени выше на ${ik.stats.lift} см (тело в игре ниже), недотяг до ступени до ${ik.stats.short.toFixed(1)} см`,
    );
  info[name] = {
    duration: Number(duration.toFixed(4)),
    rise: Number((rise * scale).toFixed(4)),
    steps: 2,
  };
  console.log(`${name}: ${frames} кадров, ${duration.toFixed(2)} с, подъём за цикл ${(rise * scale).toFixed(3)} м (масштаб ${scale.toFixed(4)})`);
}

await new NodeIO().write(OUT, out);
await writeFile(OUT_INFO, JSON.stringify(info, null, 2) + '\n');
console.log('→', path.relative(ROOT, OUT), '+', path.relative(ROOT, OUT_INFO));
