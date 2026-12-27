import * as THREE from 'three';
import { CourseDef, ThemeId, WorldVectors } from './constants';
import { WorldSampler } from './WorldSampler';

export class RoadAndCourseRenderer {
  readonly group = new THREE.Group();
  private readonly cycleLineMat: THREE.LineBasicMaterial;
  private readonly roadLineMat: THREE.LineBasicMaterial;
  private readonly courseGroup = new THREE.Group();
  private readonly rentalMarkers: THREE.InstancedMesh | null = null;
  private chevronUniform = { value: 0 };

  constructor(vectors: WorldVectors, sampler: WorldSampler) {
    this.cycleLineMat = new THREE.LineBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0.78,
    });
    this.roadLineMat = new THREE.LineBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.25,
    });

    // Build merged LineSegments for cycleways (super fast, 1 draw call!)
    const cPos: number[] = [];
    for (const cw of vectors.cycleways) {
      for (let i = 0; i < cw.pts.length - 1; i++) {
        const [x1, z1] = cw.pts[i];
        const [x2, z2] = cw.pts[i + 1];
        const y1 = Math.max(sampler.meta.waterLevel + 0.8, sampler.sampleTerrain(x1, z1)) + 1.15;
        const y2 = Math.max(sampler.meta.waterLevel + 0.8, sampler.sampleTerrain(x2, z2)) + 1.15;
        cPos.push(x1, y1, z1, x2, y2, z2);
      }
    }
    if (cPos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
      this.group.add(new THREE.LineSegments(g, this.cycleLineMat));
    }

    // Build merged LineSegments for main arterial roads (visible sharply in Twin & Night modes)
    const rPos: number[] = [];
    for (const rd of vectors.mainRoads) {
      for (let i = 0; i < rd.pts.length - 1; i++) {
        const [x1, z1] = rd.pts[i];
        const [x2, z2] = rd.pts[i + 1];
        const y1 = Math.max(sampler.meta.waterLevel + 0.8, sampler.sampleTerrain(x1, z1)) + 0.9;
        const y2 = Math.max(sampler.meta.waterLevel + 0.8, sampler.sampleTerrain(x2, z2)) + 0.9;
        rPos.push(x1, y1, z1, x2, y2, z2);
      }
    }
    if (rPos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      this.group.add(new THREE.LineSegments(g, this.roadLineMat));
    }

    // Seoul 따릉이 bicycle rental dock beacons (green vertical pins)
    if (vectors.bikeRentals.length > 0) {
      const pinGeom = new THREE.CylinderGeometry(1.1, 0.3, 6.5, 6);
      pinGeom.translate(0, 3.25, 0);
      const pinMat = new THREE.MeshBasicMaterial({
        color: 0x10b981,
        transparent: true,
        opacity: 0.72,
      });
      this.rentalMarkers = new THREE.InstancedMesh(pinGeom, pinMat, vectors.bikeRentals.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < vectors.bikeRentals.length; i++) {
        const [x, z] = vectors.bikeRentals[i];
        const y = Math.max(sampler.meta.waterLevel + 0.6, sampler.sampleTerrain(x, z));
        dummy.position.set(x, y + 0.2, z);
        dummy.updateMatrix();
        this.rentalMarkers.setMatrixAt(i, dummy.matrix);
      }
      this.rentalMarkers.instanceMatrix.needsUpdate = true;
      this.group.add(this.rentalMarkers);
    }

    this.group.add(this.courseGroup);
  }

  setCourse(course: CourseDef | null) {
    while (this.courseGroup.children.length > 0) {
      const c = this.courseGroup.children.pop() as THREE.Mesh;
      c.geometry?.dispose();
    }
    if (!course || course.points.length < 2) return;

    const pts = course.points.map(([x, y, z]) => new THREE.Vector3(x, y + (course.mode === 'flight' ? 0 : 0.75), z));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeRad = course.mode === 'flight' ? 2.2 : 0.75;
    const geom = new THREE.TubeGeometry(curve, Math.min(360, course.points.length * 2), tubeRad, 6, false);

    const col = new THREE.Color(course.color || '#00d2ff');
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: this.chevronUniform,
        uColor: { value: col },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          float pulse = fract(vUv.x * 28.0 - uTime * 1.4);
          float glow = smoothstep(0.0, 0.25, pulse) * smoothstep(0.95, 0.45, pulse);
          float alpha = 0.22 + glow * 0.46;
          gl_FragColor = vec4(uColor * (1.0 + glow * 0.5), alpha);
        }
      `,
    });

    const mesh = new THREE.Mesh(geom, mat);
    this.courseGroup.add(mesh);

    // Gate rings along flight tour or start/finish beacon
    const ringGeom = new THREE.TorusGeometry(course.mode === 'flight' ? 22 : 5.5, course.mode === 'flight' ? 1.4 : 0.45, 8, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.72 });
    const nGates = course.mode === 'flight' ? 10 : 6;
    for (let i = 0; i <= nGates; i++) {
      const t = i / nGates;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t);
      const ring = new THREE.Mesh(ringGeom, ringMat);
      ring.position.copy(p);
      ring.position.y += course.mode === 'flight' ? 0 : 3.2;
      ring.lookAt(ring.position.clone().add(tan));
      this.courseGroup.add(ring);
    }
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'twin') {
      this.cycleLineMat.color.setHex(0x10b981);
      this.cycleLineMat.opacity = 1.0;
      this.roadLineMat.color.setHex(0x38bdf8);
      this.roadLineMat.opacity = 0.45;
    } else if (theme === 'night') {
      this.cycleLineMat.color.setHex(0xfb7185);
      this.cycleLineMat.opacity = 0.92;
      this.roadLineMat.color.setHex(0xfde68a);
      this.roadLineMat.opacity = 0.42;
    } else if (theme === 'sunset') {
      this.cycleLineMat.color.setHex(0xf97316);
      this.cycleLineMat.opacity = 0.85;
      this.roadLineMat.color.setHex(0xfef3c7);
      this.roadLineMat.opacity = 0.25;
    } else {
      this.cycleLineMat.color.setHex(0xf43f5e);
      this.cycleLineMat.opacity = 0.78;
      this.roadLineMat.color.setHex(0xe2e8f0);
      this.roadLineMat.opacity = 0.16;
    }
  }

  update(elapsedSec: number) {
    this.chevronUniform.value = elapsedSec;
  }
}
