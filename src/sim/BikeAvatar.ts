import * as THREE from 'three';

export class BikeAvatar {
  readonly root = new THREE.Group();
  readonly cockpitGroup = new THREE.Group();
  private readonly forkPivot = new THREE.Group();
  private readonly frontWheel: THREE.Group;
  private readonly rearWheel: THREE.Group;
  private readonly crankPivot = new THREE.Group();
  private readonly riderTorso: THREE.Mesh;
  private readonly leftLeg: THREE.Mesh;
  private readonly rightLeg: THREE.Mesh;
  private readonly headLight: THREE.SpotLight;
  private readonly headGlow: THREE.MeshBasicMaterial;
  private readonly tailGlow: THREE.MeshBasicMaterial;
  private readonly computerCanvas: HTMLCanvasElement;
  private readonly computerCtx: CanvasRenderingContext2D;
  private readonly computerTex: THREE.CanvasTexture;

  constructor() {
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.25, metalness: 0.72 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.35 });
    const jerseyMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.85 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf3c6a5, roughness: 0.7 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });

    const makeWheel = () => {
      const wg = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.032, 8, 20), darkMat);
      tire.rotation.y = Math.PI / 2;
      wg.add(tire);
      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 0.09, 8),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.8 })
      );
      hub.rotation.z = Math.PI / 2;
      wg.add(hub);
      // 4 visible spoke pairs so wheel rotation reads clearly
      const spokeMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1 });
      for (let i = 0; i < 4; i++) {
        const sp = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.66, 0.015), spokeMat);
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
    const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.62, 8), frameMat);
    topTube.position.set(0, 0.84, 0.04);
    topTube.rotation.x = Math.PI / 2 - 0.08;
    const seatTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.68, 8), frameMat);
    seatTube.position.set(0, 0.66, 0.25);
    seatTube.rotation.x = -0.25;
    const stay = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.48), frameMat);
    stay.position.set(0, 0.35, 0.34);
    this.root.add(downTube, topTube, seatTube, stay);

    // Saddle
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.26), darkMat);
    saddle.position.set(0, 1.0, 0.33);
    this.root.add(saddle);

    // Fork + Front wheel + Handlebar pivot
    this.forkPivot.position.set(0, 0.84, -0.34);
    const fork = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.55, 8), frameMat);
    fork.position.set(0, -0.24, -0.10);
    fork.rotation.x = 0.32;
    this.frontWheel = makeWheel();
    this.frontWheel.position.set(0, -0.49, -0.21);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.46, 8), darkMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 0.06, -0.05);
    this.forkPivot.add(fork, this.frontWheel, bar);
    this.root.add(this.forkPivot);

    // Headlight & Taillight
    this.headGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const hLamp = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), this.headGlow);
    hLamp.position.set(0, 0.06, -0.10);
    this.forkPivot.add(hLamp);

    this.headLight = new THREE.SpotLight(0xfff4d6, 0, 58, Math.PI / 5, 0.55, 1.2);
    this.headLight.position.set(0, 0.92, -0.48);
    this.headLight.target.position.set(0, 0.2, -16);
    this.root.add(this.headLight, this.headLight.target);

    this.tailGlow = new THREE.MeshBasicMaterial({ color: 0xff2244 });
    const tLamp = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, 0.03), this.tailGlow);
    tLamp.position.set(0, 0.96, 0.46);
    this.root.add(tLamp);

    // Crank pivot
    this.crankPivot.position.set(0, 0.35, 0.14);
    const crankArm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.32), darkMat);
    this.crankPivot.add(crankArm);
    this.root.add(this.crankPivot);

    // Stylized articulated rider
    this.riderTorso = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.38, 6, 10), jerseyMat);
    this.riderTorso.position.set(0, 1.32, 0.10);
    this.riderTorso.rotation.x = -0.68;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 12), skinMat);
    head.position.set(0, 0.34, -0.02);
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.132, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
      helmetMat
    );
    helmet.position.set(0, 0.36, -0.02);
    this.riderTorso.add(head, helmet);
    this.root.add(this.riderTorso);

    this.leftLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.46, 5, 8), darkMat);
    this.rightLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.46, 5, 8), darkMat);
    this.leftLeg.position.set(-0.12, 0.78, 0.16);
    this.rightLeg.position.set(0.12, 0.78, 0.16);
    this.root.add(this.leftLeg, this.rightLeg);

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
    this.headLight.intensity = isNight ? 18 : isSunset ? 6 : 0;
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

    // Rider pedaling animation
    const bob = sprinting ? Math.sin(crankAngle * 2) * 0.045 : 0;
    this.riderTorso.position.y = (sprinting ? 1.40 : 1.32) + bob;
    this.riderTorso.rotation.x = sprinting ? -0.82 : -0.68;

    this.leftLeg.position.y = 0.72 + Math.sin(crankAngle) * 0.12;
    this.leftLeg.position.z = 0.18 + Math.cos(crankAngle) * 0.08;
    this.leftLeg.rotation.x = -0.35 + Math.cos(crankAngle) * 0.25;

    this.rightLeg.position.y = 0.72 + Math.sin(crankAngle + Math.PI) * 0.12;
    this.rightLeg.position.z = 0.18 + Math.cos(crankAngle + Math.PI) * 0.08;
    this.rightLeg.rotation.x = -0.35 + Math.cos(crankAngle + Math.PI) * 0.25;

    // Update 1st-person cycle computer screen texture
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
