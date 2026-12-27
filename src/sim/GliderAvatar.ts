import * as THREE from 'three';

export class GliderAvatar {
  readonly root = new THREE.Group();
  private readonly trailMat: THREE.MeshBasicMaterial;
  private readonly jetMat: THREE.MeshBasicMaterial;

  constructor() {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25, metalness: 0.45 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0x9333ea, roughness: 0.35, metalness: 0.4 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.12, metalness: 0.85 });

    // Sleek futuristic aero-glider / wingsuit craft facing -Z
    const fuselage = new THREE.Mesh(new THREE.ConeGeometry(0.45, 4.2, 12), bodyMat);
    fuselage.rotation.x = -Math.PI / 2;
    this.root.add(fuselage);

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.36, 12, 10), canopyMat);
    canopy.scale.set(0.95, 0.72, 2.2);
    canopy.position.set(0, 0.24, -0.35);
    this.root.add(canopy);

    // Swept main wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(3.4, 1.3);
    wingShape.lineTo(3.4, 1.75);
    wingShape.lineTo(0, 1.1);
    wingShape.closePath();

    const extrude = { depth: 0.1, bevelEnabled: false };
    const rWing = new THREE.Mesh(new THREE.ExtrudeGeometry(wingShape, extrude), bodyMat);
    rWing.rotation.x = Math.PI / 2;
    rWing.position.set(0.22, 0.04, -0.35);
    const lWing = rWing.clone();
    lWing.scale.x = -1;
    lWing.position.x = -0.22;
    this.root.add(rWing, lWing);

    // Winglets
    const wlGeom = new THREE.BoxGeometry(0.08, 0.72, 0.55);
    const wlR = new THREE.Mesh(wlGeom, accentMat);
    wlR.position.set(3.58, 0.34, 1.15);
    wlR.rotation.z = -0.18;
    const wlL = new THREE.Mesh(wlGeom, accentMat);
    wlL.position.set(-3.58, 0.34, 1.15);
    wlL.rotation.z = 0.18;
    this.root.add(wlR, wlL);

    // Wingtip contrails
    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const trailGeom = new THREE.PlaneGeometry(0.14, 9.0);
    trailGeom.rotateX(-Math.PI / 2);
    trailGeom.translate(0, 0, 4.5);
    const trR = new THREE.Mesh(trailGeom, this.trailMat);
    trR.position.set(3.58, 0.6, 1.4);
    const trL = new THREE.Mesh(trailGeom, this.trailMat);
    trL.position.set(-3.58, 0.6, 1.4);
    this.root.add(trR, trL);

    // Afterburner jet glow
    this.jetMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
    });
    const jet = new THREE.Mesh(new THREE.ConeGeometry(0.28, 1.8, 10), this.jetMat);
    jet.rotation.x = Math.PI / 2;
    jet.position.set(0, 0, 2.85);
    this.root.add(jet);
  }

  update(boosting: boolean, visible: boolean) {
    this.root.visible = visible;
    if (!visible) return;
    this.trailMat.opacity = boosting ? 0.72 : 0.28;
    this.jetMat.color.setHex(boosting ? 0xf59e0b : 0x38bdf8);
    this.jetMat.opacity = boosting ? 0.92 : 0.45;
  }
}
