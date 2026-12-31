import {
  CanvasTexture,
  CatmullRomCurve3,
  Group,
  Mesh,
  MeshPhongMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
} from "three";

type Pose = {
  t: number;
  blink: number;
  think: number;
  attention: number;
  jaw: number;
  smile: number;
  spread: number;
  gesture: number;
  glance: number;
};

const { sin, cos, PI, abs, pow } = Math;

// Project a sphere onto a rounded box. Larger exponents flatten the faces.
function shell(power: number) {
  const shape = new SphereGeometry(1, 80, 48);
  const { position, normal, uv } = shape.attributes;
  const point = new Vector3();
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    const { x, y, z } = point;
    const radial = pow(
      abs(x) ** power + abs(y) ** power + abs(z) ** power,
      1 / power,
    );
    position.setXYZ(i, x / radial, y / radial, z / radial);
    uv.setXY(i, 0.5 + x / (2 * radial), 0.5 + y / (2 * radial));
    const gradient = (v: number) => Math.sign(v) * abs(v) ** (power - 1);
    point.set(gradient(x), gradient(y), gradient(z)).normalize();
    normal.setXYZ(i, point.x, point.y, point.z);
  }
  return shape;
}

function display() {
  const surface = new OffscreenCanvas(620, 464);
  const ctx = surface.getContext("2d");
  if (!ctx) throw Error("Avatar display unavailable");
  const map = new CanvasTexture(surface);
  map.colorSpace = SRGBColorSpace;
  map.generateMipmaps = false;
  const material = new MeshPhongMaterial({
    color: 0,
    emissive: 0xffffff,
    emissiveMap: map,
    specular: 0x435064,
    shininess: 24,
  });
  const bg = ctx.createRadialGradient(310, 220, 10, 310, 220, 310);
  bg.addColorStop(0, "#031016");
  bg.addColorStop(0.86, "#081320");
  bg.addColorStop(1, "#010710");
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.strokeStyle = "#a2ffee";
  ctx.shadowColor = "#00ffaf";
  let last: number[] = [];
  const draw = ({
    blink,
    think,
    attention,
    smile,
    jaw,
    spread,
    glance,
  }: Pose) => {
    // Reuse the texture while only the head and torso are moving.
    const values = [blink, think, attention, smile, jaw, spread, glance];
    if (values.every((value, i) => value === last[i])) return;
    last = values;
    ctx.fillStyle = bg;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillRect(0, 0, 620, 464);
    ctx.setTransform(2, 0, 0, 2, 310, 232);
    ctx.fillStyle = "#a2ffee";
    const glow = () => {
      for (const blur of [31, 10]) {
        ctx.shadowBlur = blur;
        ctx.stroke();
      }
    };
    // The cheerful resting arcs open into attentive eyes and track the glance.
    const attentive = Math.min(1, think + attention);
    for (const side of [-1, 1]) {
      const x = side * 79 + think * 5 + glance * 12;
      const y = -9 + think * 6 - glance * 19;
      const half = 28 - 26 * attentive * (1 - blink);
      const arch = 18 * (1 - attentive) * (1 - blink) + 5 * smile;
      ctx.beginPath();
      ctx.moveTo(x - half, y + arch / 2);
      ctx.quadraticCurveTo(x, y - 1.5 * arch, x + half, y + arch / 2);
      ctx.lineWidth = 5 + (1 - blink) * (7 + 12 * attentive);
      glow();
    }
    const w = 46 + 10 * smile - 14 * think + 14 * spread - 10 * jaw;
    const y = 63 + think * 5;
    const curve = 22 + 5 * smile - 16 * think;
    ctx.beginPath();
    ctx.moveTo(-w, y);
    ctx.quadraticCurveTo(0, y + curve - jaw * 25, w, y);
    ctx.quadraticCurveTo(0, y + curve + 13 + jaw * 36, -w, y);
    ctx.closePath();
    ctx.lineWidth = 7;
    glow();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.stroke();
    map.needsUpdate = true;
  };
  return { material, draw };
}

export function robot() {
  const body = new Group(),
    head = new Group(),
    torso = new Group();
  body.add(head, torso);
  const round = shell(2),
    soft = shell(2.65),
    box = shell(3.6);
  const plastic = (color: number) =>
    new MeshPhongMaterial({ color, specular: 0x484848, shininess: 34 });
  const ivory = plastic(0xfde5cb),
    teal = plastic(0x009b9d),
    orange = plastic(0xff7518);
  const dark = new MeshPhongMaterial({
    color: 0x24232a,
    specular: 0x25252c,
    shininess: 22,
  });
  const navy = plastic(0x182940);
  function part(
    parent: Group,
    shape: SphereGeometry,
    material: MeshPhongMaterial,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const mesh = new Mesh(shape, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  part(torso, round, ivory, 0, -295, 0, 164, 169, 102);
  part(torso, box, navy, 0, -128, 0, 64, 29, 59);
  part(head, soft, ivory, 0, 0, 0, 183, 158, 115);
  const screen = display();
  part(head, box, screen.material, 0, 0, 87, 155, 116, 48);

  function frame(points: Vector3[], radius: number, closed = false) {
    const path = new CatmullRomCurve3(points, closed);
    head.add(
      new Mesh(
        new TubeGeometry(path, closed ? 80 : 16, radius, 12, closed),
        dark,
      ),
    );
  }
  frame(
    [
      new Vector3(-18, 30, 144),
      new Vector3(0, 36, 144),
      new Vector3(18, 30, 144),
    ],
    8,
  );
  for (const s of [-1, 1]) {
    part(torso, round, ivory, s * 166, -302, -14, 65, 112, 65).rotation.z =
      s * 0.41;
    part(torso, soft, teal, s * 165, -212, 5, 58, 72, 81).rotation.z = s * 0.71;
    part(head, soft, ivory, s * 177, -3, 0, 30, 61, 57);
    part(head, box, orange, s * 181, 15, 55, 10, 22, 18);
    part(head, box, dark, s * 164, 32, 90, 8, 10, 48).rotation.y = -s * 0.36;
    // The rims follow the visor around the temples.
    const points = Array.from({ length: 48 }, (_, i) => {
      const a = (i * PI) / 24;
      const corner = (v: number) => Math.sign(v) * abs(v) ** 0.65;
      const x = 84 + 69 * corner(cos(a)),
        y = 55 * corner(sin(a));
      return new Vector3(s * (x + y * 0.07), 13 + y, 145 - 21 * (x / 150) ** 4);
    });
    frame(points, 6.7, true);
  }

  // Stagger the tips along the crown so the short locks sweep to one side.
  // Each lock has a tip (x, y) and a horizontal offset from its root.
  const locks = [
    [-143, 151, 3],
    [-118, 169, 16],
    [-84, 184, 32],
    [-40, 196, 50],
    [24, 205, 80],
    [78, 195, 90],
    [115, 179, 85],
    [142, 162, 67],
    [155, 143, 38],
  ];
  for (const [i, [x, y, sweep]] of locks.entries()) {
    const fin = new SphereGeometry(1, 32, 28);
    const p = fin.attributes.position;
    const edge = ((2 * i) / (locks.length - 1) - 1) ** 2;
    for (let j = 0; j < p.count; j++) {
      const v = (p.getY(j) + 1) / 2;
      const width = (1 - 0.46 * v) * (1 - 0.55 * edge);
      p.setXYZ(
        j,
        x - sweep * (1 - v) * (1 + 0.22 * v) + 54 * p.getX(j) * width,
        y - 79 * (1 - v),
        -28 + 54 * p.getZ(j) * (1 - 0.45 * v) - i * 4,
      );
    }
    fin.computeVertexNormals();
    head.add(new Mesh(fin, dark));
  }
  return {
    body,
    pose(p: Pose) {
      const { t, think, attention, jaw, gesture } = p;
      const breath = 1.6 * sin(t * 1.72);
      torso.position.y = breath;
      head.position.set(-10 * gesture, 39 + breath * 0.8, 0);
      const sway = 1 - 0.65 * think;
      head.rotation.set(
        0.017 * sin(t * 2.35) * sway +
          0.028 * attention * (1 - jaw) +
          0.045 * think -
          0.125 * gesture +
          0.01 * jaw,
        0.039 * sin(t * 1.12) * sway + 0.04 * think + 0.07 * gesture,
        0.018 * sin(t * 0.9) * sway +
          0.022 * think +
          0.142 * gesture -
          0.027 * attention,
      );
      screen.draw(p);
    },
  };
}
