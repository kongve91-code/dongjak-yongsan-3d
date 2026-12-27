import * as THREE from 'three';

export class GliderAvatar {
  readonly root = new THREE.Group();
  private readonly trailMat: THREE.MeshBasicMaterial;
  private readonly jetMat: THREE.MeshBasicMaterial;
  private readonly leftAileron: THREE.Mesh;
  private readonly rightAileron: THREE.Mesh;

  constructor() {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.22, metalness: 0.42 });
    const carbonMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.32, metalness: 0.72 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0x9333ea, roughness: 0.30, metalness: 0.55 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.08, metalness: 0.92 });

    // Sleek carbon-white & titanium aero-jet glider facing -Z
    const fuselage = new THREE.Mesh(new THREE.ConeGeometry(0.42, 4.6, 14), bodyMat);
    fuselage.rotation.x = -Math.PI / 2;
    this.root.add(fuselage);

    const noseCap = new THREE.Mesh(new THREE.ConeGeometry(0.20, 0.9, 12), carbonMat);
    noseCap.rotation.x = -Math.PI / 2;
    noseCap.position.set(0, 0, -2.55);
    this.root.add(noseCap);

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 10), canopyMat);
    canopy.scale.set(0.92, 0.70, 2.3);
    canopy.position.set(0, 0.24, -0.35);
    this.root.add(canopy);

    // Swept main wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(3.6, 1.3);
    wingShape.lineTo(3.6, 1.78);
    wingShape.lineTo(0, 1.1);
    wingShape.closePath();

    const extrude = { depth: 0.09, bevelEnabled: false };
    const rWing = new THREE.Mesh(new THREE.ExtrudeGeometry(wingShape, extrude), bodyMat);
    rWing.rotation.x = Math.PI / 2;
    rWing.position.set(0.22, 0.04, -0.35);
    const lWing = rWing.clone();
    lWing.scale.x = -1;
    lWing.position.x = -0.22;
    this.root.add(rWing, lWing);

    // Articulated left/right ailerons (deflect with roll & pitch!)
    const ailGeom = new THREE.BoxGeometry(1.15, 0.06, 0.28);
    this.rightAileron = new THREE.Mesh(ailGeom, carbonMat);
    this.rightAileron.position.set(2.55, 0.0, 1.15);
    this.rightAileron.rotation.y = -0.28;
    this.leftAileron = new THREE.Mesh(ailGeom, carbonMat);
    this.leftAileron.position.set(-2.55, 0.0, 1.15);
    this.leftAileron.rotation.y = 0.28;
    this.root.add(this.rightAileron, this.leftAileron);

    // Canted twin V-tails
    const tailGeom = new THREE.BoxGeometry(0.08, 0.92, 0.72);
    const tailR = new THREE.Mesh(tailGeom, carbonMat);
    tailR.position.set(0.45, 0.36, 1.85);
    tailR.rotation.z = -0.62;
    const tailL = new THREE.Mesh(tailGeom, carbonMat);
    tailL.position.set(-0.45, 0.36, 1.85);
    tailL.rotation.z = 0.62;
    this.root.add(tailR, tailL);

    // Winglets + red/green navigation wingtip lights
    const wlGeom = new THREE.BoxGeometry(0.08, 0.78, 0.56);
    const wlR = new THREE.Mesh(wlGeom, accentMat);
    wlR.position.set(3.78, 0.36, 1.18);
    wlR.rotation.z = -0.18;
    const wlL = new THREE.Mesh(wlGeom, accentMat);
    wlL.position.set(-3.78, 0.36, 1.18);
    wlL.rotation.z = 0.18;
    this.root.add(wlR, wlL);

    const navR = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshBasicMaterial({ color: 0x22c55e }));
    navR.position.set(3.84, 0.72, 1.24);
    const navL = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    navL.position.set(-3.84, 0.72, 1.24);
    this.root.add(navR, navL);

    // Twin turbojet nacelles + glowing exhaust rings
    this.jetMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.75,
    });
    for (const side of [-1, 1]) {
      const nac = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.25, 10), carbonMat);
      nac.rotation.x = Math.PI / 2;
      nac.position.set(side * 0.72, -0.12, 1.55);
      const glow = new THREE.Mesh(new THREE.ConeGeometry(0.17, 1.4, 10), this.jetMat);
      glow.rotation.x = Math.PI / 2;
      glow.position.set(side * 0.72, -0.12, 2.72);
      this.root.add(nac, glow);
    }

    // Wingtip contrails
    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const trailGeom = new THREE.PlaneGeometry(0.14, 10.5);
    trailGeom.rotateX(-Math.PI / 2);
    trailGeom.translate(0, 0, 5.25);
    const trR = new THREE.Mesh(trailGeom, this.trailMat);
    trR.position.set(3.78, 0.65, 1.45);
    const trL = new THREE.Mesh(trailGeom, this.trailMat);
    trL.position.set(-3.78, 0.65, 1.45);
    this.root.add(trR, trL);
  }

  update(boosting: boolean, visible: boolean, roll = 0, pitch = 0) {
    this.root.visible = visible;
    if (!visible) return;
    this.rightAileron.rotation.x = -roll * 0.48 + pitch * 0.35;
    this.leftAileron.rotation.x = roll * 0.48 + pitch * 0.35;
    this.trailMat.opacity = boosting ? 0.78 : 0.28;
    this.jetMat.color.setHex(boosting ? 0xf59e0b : 0x38bdf8);
    this.jetMat.opacity = boosting ? 0.95 : 0.55;
  }
}
