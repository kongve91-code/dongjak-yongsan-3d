import { BikeCameraMode, WeatherState } from '../world/constants';
import { WorldSampler } from '../world/WorldSampler';
import { BikeAvatar } from './BikeAvatar';

export interface BikeInput {
  forward: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  sprint: boolean;
  jump: boolean;
  yawOffset: number;
  pitchOffset: number;
  analogSteer?: number; // -1..+1
  analogThrottle?: number; // 0..1
}

export class BicycleController {
  x = 0;
  y = 22;
  z = 0;
  heading = 0; // 0 = North (-Z), +PI/2 = East (+X)
  speed = 0; // m/s
  vy = 0;
  leanAngle = 0;
  steerAngle = 0;
  wheelAngle = 0;
  crankAngle = 0;
  gear = 3; // 1..8
  autoGear = true;
  cameraMode: BikeCameraMode = 'chase';

  powerW = 0;
  cadenceRpm = 0;
  slopeGrade = 0;
  surfaceKind: 'cycleway' | 'bridge' | 'road' | 'ground' | 'water' = 'bridge';
  surfaceName = '한강대교';
  onBridgeId: string | null = null;
  coasting = false;
  grounded = true;

  // Realistic 8-speed gear ratios (meters of rollout per crank revolution / wheel circumference)
  private readonly gearRatios = [1.45, 1.85, 2.30, 2.80, 3.35, 3.95, 4.60, 5.40];
  private readonly massKg = 84; // rider + bike
  private readonly wheelRadius = 0.35;

  place(x: number, z: number, headingRad: number, sampler: WorldSampler, hintY = 35) {
    this.x = x;
    this.z = z;
    this.heading = headingRad;
    this.speed = 0;
    this.vy = 0;
    this.leanAngle = 0;
    this.grounded = true;
    const surf = sampler.sampleRideableSurface(
      x,
      z,
      hintY,
      Math.sin(headingRad),
      -Math.cos(headingRad)
    );
    this.y = surf.elevation;
    this.slopeGrade = surf.slopeGrade;
    this.surfaceKind = surf.surfaceKind;
    this.surfaceName = surf.surfaceName;
    this.onBridgeId = surf.onBridgeId;
  }

  shiftUp() {
    this.autoGear = false;
    this.gear = Math.min(8, this.gear + 1);
  }

  shiftDown() {
    this.autoGear = false;
    this.gear = Math.max(1, this.gear - 1);
  }

  toggleAutoGear(): boolean {
    this.autoGear = !this.autoGear;
    return this.autoGear;
  }

  toggleCamera(): BikeCameraMode {
    this.cameraMode = this.cameraMode === 'chase' ? 'cockpit' : 'chase';
    return this.cameraMode;
  }

  update(
    dt: number,
    input: BikeInput,
    sampler: WorldSampler,
    weather: WeatherState,
    avatar: BikeAvatar
  ) {
    const fwdX = Math.sin(this.heading);
    const fwdZ = -Math.cos(this.heading);

    // Steering response softens slightly at high speed for realistic handling
    const kbSteer = (input.left ? -1 : 0) + (input.right ? 1 : 0);
    const steerInput = kbSteer !== 0 ? kbSteer : Math.max(-1, Math.min(1, input.analogSteer ?? 0));
    this.steerAngle += (steerInput - this.steerAngle) * Math.min(1, dt * 10);
    const maxTurnRate = 2.15 / (1 + this.speed * 0.095);
    const turnRate = this.steerAngle * maxTurnRate * (this.speed > 0.4 ? 1 : 0.45);
    this.heading += turnRate * dt; // +right turns clockwise (+heading)

    // Auto-gear selection based on speed & slope
    if (this.autoGear) {
      const targetRatio = Math.max(1.4, Math.min(5.4, (this.speed * 0.25 + 1.4) / (1 + Math.max(0, this.slopeGrade) * 3.5)));
      let bestG = 1;
      let bestDiff = Infinity;
      for (let i = 0; i < this.gearRatios.length; i++) {
        const d = Math.abs(this.gearRatios[i] - targetRatio);
        if (d < bestDiff) { bestDiff = d; bestG = i + 1; }
      }
      this.gear = bestG;
    }

    // Real-world bicycle power & resistance physics
    const g = 9.81;
    const rho = 1.225;
    const cda = input.sprint ? 0.30 : 0.36;
    const crr =
      this.surfaceKind === 'cycleway' || this.surfaceKind === 'bridge' ? 0.0045 : 0.011;

    // Wind projection along forward axis (+ = tailwind, - = headwind)
    const tailwindMs = weather.windVecX * fwdX + weather.windVecZ * fwdZ;
    const airSpeed = this.speed - tailwindMs;
    const fAero = 0.5 * rho * cda * airSpeed * Math.abs(airSpeed);
    const fRoll = this.massKg * g * crr * Math.sign(Math.max(0.01, this.speed));
    const slopeSin = Math.sin(Math.atan(this.slopeGrade));
    const fSlope = this.massKg * g * slopeSin;

    let fDrive = 0;
    this.coasting = false;
    const throttle = input.forward ? 1 : Math.max(0, Math.min(1, input.analogThrottle ?? 0));
    if (throttle > 0.08 && !input.brake) {
      const baseWatts = (input.sprint ? 510 : 230) * Math.max(0.45, throttle);
      const ratio = this.gearRatios[this.gear - 1];
      const vEff = Math.max(1.8, this.speed);
      // Slight efficiency curve favoring proper cadence
      const wheelCirc = 2 * Math.PI * this.wheelRadius;
      const rpm = (this.speed / (wheelCirc * ratio)) * 60;
      const rpmEff = 1 - Math.min(0.32, Math.abs(rpm - 82) / 160);
      this.powerW = Math.round(baseWatts * (0.78 + 0.22 * rpmEff));
      this.cadenceRpm = Math.max(38, Math.min(130, Math.round(rpm)));
      fDrive = this.powerW / vEff;
      // Add smooth launch torque from standstill
      if (this.speed < 4.5) fDrive = Math.max(fDrive, input.sprint ? 260 : 155);
    } else {
      this.powerW = 0;
      this.cadenceRpm = 0;
      this.coasting = this.speed > 2.5 && !input.brake;
    }

    const fBrake = input.brake ? (this.speed > 0.2 ? 560 : 0) : 0;
    const fNet = fDrive - fAero - fRoll - fSlope - fBrake;
    const accel = fNet / this.massKg;

    this.speed += accel * dt;
    // Clamp realistic bicycle speed range (up to 68 km/h downhill sprint)
    const maxSpeed = input.sprint ? 18.8 : this.slopeGrade < -0.03 ? 17.5 : 13.8;
    if (this.speed > maxSpeed) this.speed += (maxSpeed - this.speed) * Math.min(1, dt * 3.5);
    if (this.speed < 0) this.speed = 0;

    // Integrate horizontal position
    const nextX = this.x + Math.sin(this.heading) * this.speed * dt;
    const nextZ = this.z - Math.cos(this.heading) * this.speed * dt;
    const [cx, cz] = sampler.clampToWorld(nextX, nextZ, 80);

    // Building collision (soft sliding pushback)
    const col = sampler.resolveBuildingCollision(cx, cz, this.y + 1.0, 0.9);
    if (col.hit) {
      this.speed *= 0.65;
    }
    this.x = col.x;
    this.z = col.z;

    // Surface following with bridge underpass rule
    const surf = sampler.sampleRideableSurface(
      this.x,
      this.z,
      this.y,
      Math.sin(this.heading),
      -Math.cos(this.heading)
    );
    this.slopeGrade = surf.slopeGrade;
    this.surfaceKind = surf.surfaceKind;
    this.surfaceName = surf.surfaceName;
    this.onBridgeId = surf.onBridgeId;

    // Bunny-hop jump & gravity
    if (input.jump && this.grounded) {
      this.vy = 5.1;
      this.grounded = false;
    }

    const targetY = surf.surfaceKind === 'water' ? sampler.meta.waterLevel + 0.05 : surf.elevation;
    if (!this.grounded || this.y > targetY + 0.35) {
      this.vy -= 14.5 * dt;
      this.y += this.vy * dt;
      if (this.y <= targetY) {
        this.y = targetY;
        this.vy = 0;
        this.grounded = true;
      }
    } else {
      // Smooth suspension follow along bridges and Seoul hills
      this.y += (targetY - this.y) * Math.min(1, dt * 16);
      this.vy = 0;
      this.grounded = true;
    }

    // Gentle speed resistance if riding across river water edge (float-rescue)
    if (surf.surfaceKind === 'water') {
      this.speed *= Math.max(0.5, 1 - dt * 1.4);
      this.surfaceName = '한강 수변 (다리 위로 올라가세요!)';
    }

    // Lean angle from centripetal acceleration: atan(v^2 * turnRate / g)
    const targetLean = Math.max(
      -0.46,
      Math.min(0.46, Math.atan((this.speed * this.speed * (turnRate / Math.max(1, this.speed))) / g))
    );
    this.leanAngle += (targetLean - this.leanAngle) * Math.min(1, dt * 8);

    // Wheel & crank rotations
    this.wheelAngle += (this.speed / this.wheelRadius) * dt;
    if (input.forward && !input.brake) {
      this.crankAngle += ((this.cadenceRpm * Math.PI * 2) / 60) * dt;
    }

    // Apply transform to 3D avatar
    avatar.root.position.set(this.x, this.y, this.z);
    avatar.root.rotation.order = 'YXZ';
    avatar.root.rotation.y = -this.heading; // +heading turns right (CW from top)
    avatar.root.rotation.x = Math.atan(this.slopeGrade) * 0.7;
    avatar.root.rotation.z = -this.leanAngle; // right turn leans toward +X (right)

    avatar.update(
      this.wheelAngle,
      this.crankAngle,
      this.steerAngle,
      input.sprint && input.forward,
      this.speed * 3.6,
      this.slopeGrade * 100,
      this.gear,
      this.cameraMode === 'cockpit'
    );
  }
}
