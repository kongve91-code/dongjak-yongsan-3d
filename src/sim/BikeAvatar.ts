import * as THREE from 'three';

export class BikeAvatar {
  readonly root = new THREE.Group();
  readonly cockpitGroup = new THREE.Group();
  private readonly forkPivot = new THREE.Group();
  private readonly frontWheel: THREE.Group;
  private readonly rearWheel: THREE.Group;
  private readonly crankPivot = new THREE.Group();
  private readonly riderTorso: THREE.Mesh;
  private readonly leftArm: THREE.Mesh;
  private readonly rightArm: THREE.Mesh;
  private readonly leftLeg: THREE.Group;
  private readonly rightLeg: THREE.Group;
  private readonly leftCalf: THREE.Mesh;
  private readonly rightCalf: THREE.Mesh;
  private readonly headLight: THREE.SpotLight;
  private readonly headGlow: THREE.MeshBasicMaterial;
  private readonly tailGlow: THREE.MeshBasicMaterial;
  private readonly speedLines: THREE.LineSegments;
  private readonly speedLineMat: THREE.LineBasicMaterial;
  private readonly computerCanvas: HTMLCanvasElement;
  private readonly computerCtx: CanvasRenderingContext2D;
  private readonly computerTex: THREE.CanvasTexture;
  private tailPulse = 0;

  constructor() {
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.22, metalness: 0.78 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.62, metalness: 0.35 });
    const rotorMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.92 });
    const jerseyMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.8 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.65 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf3c6a5, roughness: 0.68 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.24, metalness: 0.15 });
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.88 });
    const bottleMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35 });

    const makeWheel = () => {
      const wg = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.032, 8, 22), darkMat);
      tire.rotation.y = Math.PI / 2;
      wg.add(tire);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.315, 0.012, 6, 20), rotorMat);
      rim.rotation.y = Math.PI / 2;
      wg.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.09, 8), rotorMat);
      hub.rotation.z = Math.PI / 2;
      wg.add(hub);
      // Silver disc brake rotor
      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.01, 12), rotorMat);
      rotor.rotation.z = Math.PI / 2;
      rotor.position.x = -0.048;
      wg.add(rotor);
      const spokeMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1 });
      for (let i = 0; i < 4; i++) {
        const sp = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.62, 0.012), spokeMat);
        sp.rotation.x = (i * Math.PI) / 4;
        wg.add(sp);
      }
      return wg;
    };

    // Frame oriented facing -Z (forward)
    this.rearWheel = makeWheel();
    this.rearWheel.position.set(0, 0.35, 0.56);
    this.root.add(this.rearWheel);

    // Main triangle tubes
    const downTube = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.028, 0.78, 8), frameMat);
    downTube.position.set(0, 0.58, 0.02);
    downTube.rotation.x = -0.88;
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.16, 8), bottleMat);
    bottle.position.set(0, 0.58, -0.02);
    bottle.rotation.x = -0.88;
    const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.62, 8), frameMat);
    topTube.position.set(0, 0.84, 0.04);
    topTube.rotation.x = Math.PI / 2 - 0.08;
    const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.68, 8), frameMat);
    seatTube.position.set(0, 0.66, 0.25);
    seatTube.rotation.x = -0.25;

    // Dual chainstays & seatstays
    for (const side of [-1, 1]) {
      const chainStay = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.44, 6), frameMat);
      chainStay.position.set(side * 0.055, 0.35, 0.35);
      chainStay.rotation.x = Math.PI / 2;
      const seatStay = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.012, 0.54, 6), frameMat);
      seatStay.position.set(side * 0.055, 0.58, 0.44);
      seatStay.rotation.x = -0.45;
      this.root.add(chainStay, seatStay);
    }
    this.root.add(downTube, bottle, topTube, seatTube);

    // Saddle
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.036, 0.26), darkMat);
    saddle.position.set(0, 1.0, 0.33);
    this.root.add(saddle);

    // Fork + Front wheel + Road drop handlebar + brake hoods
    this.forkPivot.position.set(0, 0.84, -0.34);
    for (const side of [-1, 1]) {
      const forkLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.55, 6), frameMat);
      forkLeg.position.set(side * 0.052, -0.24, -0.10);
      forkLeg.rotation.x = 0.32;
      this.forkPivot.add(forkLeg);
    }
    this.frontWheel = makeWheel();
    this.frontWheel.position.set(0, -0.49, -0.21);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.46, 8), darkMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 0.07, -0.05);
    this.forkPivot.add(this.frontWheel, bar);
    for (const side of [-1, 1]) {
      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.075, 0.11), darkMat);
      hood.position.set(side * 0.21, 0.08, -0.12);
      hood.rotation.x = -0.25;
      const drop = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 6), darkMat);
      drop.position.set(side * 0.21, 0.01, -0.06);
      drop.rotation.x = Math.PI / 2 + 0.18;
      this.forkPivot.add(hood, drop);
    }
    this.root.add(this.forkPivot);

    // Headlight & pulsing rear red LED
    this.headGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const hLamp = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), this.headGlow);
    hLamp.position.set(0, 0.07, -0.12);
    this.forkPivot.add(hLamp);

    this.headLight = new THREE.SpotLight(0xfff4d6, 0, 62, Math.PI / 5, 0.55, 1.2);
    this.headLight.position.set(0, 0.92, -0.48);
    this.headLight.target.position.set(0, 0.2, -16);
    this.root.add(this.headLight, this.headLight.target);

    this.tailGlow = new THREE.MeshBasicMaterial({ color: 0xff2244 });
    const tLamp = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.034, 0.03), this.tailGlow);
    tLamp.position.set(0, 0.96, 0.46);
    this.root.add(tLamp);

    // Crank pivot
    this.crankPivot.position.set(0, 0.35, 0.14);
    const crankArm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.32), darkMat);
    this.crankPivot.add(crankArm);
    this.root.add(this.crankPivot);

    // Articulated Cyclist
    this.riderTorso = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.38, 6, 10), jerseyMat);
    this.riderTorso.position.set(0, 1.32, 0.10);
    this.riderTorso.rotation.x = -0.68;

    // White aero back stripe on jersey
    const backStripe = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.38, 0.04), stripeMat);
    backStripe.position.set(0, 0.0, 0.145);
    this.riderTorso.add(backStripe);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.112, 12, 12), skinMat);
    head.position.set(0, 0.34, -0.02);
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.132, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
      helmetMat
    );
    helmet.position.set(0, 0.36, -0.02);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.048, 0.07), visorMat);
    visor.position.set(0, 0.34, -0.10);
    visor.rotation.x = 0.25;
    this.riderTorso.add(head, helmet, visor);
    this.root.add(this.riderTorso);

    // Articulated arms reaching from shoulders to handlebar hoods
    const armGeom = new THREE.CapsuleGeometry(0.044, 0.42, 4, 8);
    this.leftArm = new THREE.Mesh(armGeom, jerseyMat);
    this.rightArm = new THREE.Mesh(armGeom, jerseyMat);
    this.leftArm.position.set(-0.18, 1.24, -0.14);
    this.rightArm.position.set(0.18, 1.24, -0.14);
    this.leftArm.rotation.set(0.95, 0, 0.08);
    this.rightArm.rotation.set(0.95, 0, -0.08);
    this.root.add(this.leftArm, this.rightArm);

    // Articulated legs (thigh + calf + shoe)
    const makeLeg = (side: number) => {
      const grp = new THREE.Group();
      const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.064, 0.28, 4, 8), darkMat);
      thigh.position.y = -0.12;
      const calf = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.28, 4, 8), skinMat);
      calf.position.set(0, -0.34, 0.04);
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.065, 0.20), helmetMat);
      shoe.position.set(0, -0.17, -0.05);
      calf.add(shoe);
      grp.add(thigh, calf);
      grp.position.set(side * 0.12, 0.94, 0.20);
      return { grp, calf };
    };
    const lLeg = makeLeg(-1);
    const rLeg = makeLeg(1);
    this.leftLeg = lLeg.grp;
    this.leftCalf = lLeg.calf;
    this.rightLeg = rLeg.grp;
    this.rightCalf = rLeg.calf;
    this.root.add(this.leftLeg, this.rightLeg);

    // Subtle sprint speed wind-streaks (visible only above 38 km/h)
    const slPos: number[] = [];
    for (let i = 0; i < 16; i++) {
      const sx = (Math.random() - 0.5) * 4.4;
      const sy = 0.7 + Math.random() * 1.9;
      const sz = -4.0 - Math.random() * 5.0;
      slPos.push(sx, sy, sz, sx, sy, sz + 1.8);
    }
    const slGeom = new THREE.BufferGeometry();
    slGeom.setAttribute('position', new THREE.Float32BufferAttribute(slPos, 3));
    this.speedLineMat = new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0 });
    this.speedLines = new THREE.LineSegments(slGeom, this.speedLineMat);
    this.root.add(this.speedLines);

    // 1st-person Cockpit handlebar + cycle computer canvas
    this.computerCanvas = document.createElement('canvas');
    this.computerCanvas.width = 128;
    this.computerCanvas.height = 80;
    this.computerCtx = this.computerCanvas.getContext('2d')!;
    this.computerTex = new THREE.CanvasTexture(this.computerCanvas);

    const cBar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.52, 10), darkMat);
    cBar.rotation.z = Math.PI / 2;
    cBar.position.set(0, -0.34, -0.62);
    const cStem = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.16), darkMat);
    cStem.position.set(0, -0.34, -0.54);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.13, 0.08),
      new THREE.MeshBasicMaterial({ map: this.computerTex })
    );
    screen.position.set(0, -0.29, -0.63);
    screen.rotation.x = -0.65;
    this.cockpitGroup.add(cBar, cStem, screen);
    this.cockpitGroup.visible = false;
  }

  setNightMode(isNight: boolean, isSunset: boolean) {
    this.headLight.intensity = isNight ? 20 : isSunset ? 7 : 0;
    this.headGlow.color.setHex(isNight || isSunset ? 0xfff6d1 : 0xe2e8f0);
    this.tailGlow.color.setHex(0xff2244);
  }

  update(
    wheelAngle: number,
    crankAngle: number,
    steerAngle: number,
    sprinting: boolean,
    speedKmh: number,
    slopePct: number,
    gear: number,
    cockpitActive: boolean
  ) {
    this.frontWheel.rotation.x = -wheelAngle;
    this.rearWheel.rotation.x = -wheelAngle;
    this.forkPivot.rotation.y = -steerAngle * 0.65;
    this.crankPivot.rotation.x = -crankAngle;

    this.tailPulse += 0.12;
    const pulseOn = Math.sin(this.tailPulse) > -0.2;
    this.tailGlow.color.setHex(pulseOn ? 0xff2244 : 0x7a0f22);

    const bob = sprinting ? Math.sin(crankAngle * 2) * 0.045 : 0;
    this.riderTorso.position.y = (sprinting ? 1.40 : 1.32) + bob;
    this.riderTorso.rotation.x = sprinting ? -0.82 : -0.68;

    // Slight arm follow with handlebar steering
    this.leftArm.position.y = (sprinting ? 1.30 : 1.24) + bob * 0.5;
    this.rightArm.position.y = (sprinting ? 1.30 : 1.24) + bob * 0.5;
    this.leftArm.position.z = -0.15 + steerAngle * 0.05;
    this.rightArm.position.z = -0.15 - steerAngle * 0.05;

    // Pedaling thigh + calf articulation
    this.leftLeg.rotation.x = -0.35 + Math.sin(crankAngle) * 0.42;
    this.leftCalf.rotation.x = 0.42 - Math.max(0, Math.sin(crankAngle)) * 0.45;
    this.rightLeg.rotation.x = -0.35 + Math.sin(crankAngle + Math.PI) * 0.42;
    this.rightCalf.rotation.x = 0.42 - Math.max(0, Math.sin(crankAngle + Math.PI)) * 0.45;

    // Sprint speed wind lines
    if (speedKmh > 38 && !cockpitActive) {
      this.speedLineMat.opacity = Math.min(0.45, (speedKmh - 38) / 36);
      this.speedLines.position.z = (wheelAngle * 1.4) % 4.5;
    } else {
      this.speedLineMat.opacity = 0;
    }

    this.cockpitGroup.visible = cockpitActive;
    this.root.visible = !cockpitActive;
    if (cockpitActive) {
      const ctx = this.computerCtx;
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 128, 80);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, 124, 76);
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(Math.round(speedKmh)), 64, 42);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 14px sans-serif';
      ctx.fillText(`${slopePct >= 0 ? '+' : ''}${slopePct.toFixed(1)}% · ${gear}단`, 64, 66);
      this.computerTex.needsUpdate = true;
    }
  }
}
