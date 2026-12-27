import { FlightSubMode, WeatherState } from '../world/constants';
import { WorldSampler } from '../world/WorldSampler';
import { GliderAvatar } from './GliderAvatar';

export interface FlightInput {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  boost: boolean;
  airbrake: boolean;
  yawOffset: number;
  pitchOffset: number;
  analogRoll?: number; // -1..+1
  analogPitch?: number; // -1..+1 (+ = nose up)
}

export class FlightController {
  x = 0;
  y = 140;
  z = 0;
  heading = 0; // 0 = North (-Z), +PI/2 = East (+X)
  pitch = -0.06; // rad (+ = nose up)
  roll = 0; // rad (+ = bank right)
  speed = 46; // m/s
  subMode: FlightSubMode = 'glider';

  place(x: number, y: number, z: number, headingRad: number, sampler: WorldSampler) {
    this.x = x;
    this.z = z;
    this.heading = headingRad;
    this.pitch = -0.08;
    this.roll = 0;
    this.speed = this.subMode === 'glider' ? 44 : 0;
    const gY = sampler.sampleTerrain(x, z);
    this.y = Math.max(gY + 12, y);
  }

  toggleSubMode(): FlightSubMode {
    this.subMode = this.subMode === 'glider' ? 'drone' : 'glider';
    if (this.subMode === 'glider') this.speed = Math.max(32, this.speed);
    return this.subMode;
  }

  update(
    dt: number,
    input: FlightInput,
    sampler: WorldSampler,
    weather: WeatherState,
    avatar: GliderAvatar
  ) {
    if (this.subMode === 'glider') {
      // Smooth thrilling aero-glider / wingsuit flight
      const kbBank = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const bankInput = kbBank !== 0 ? kbBank : Math.max(-1, Math.min(1, input.analogRoll ?? 0));
      const targetRoll = bankInput * 0.72;
      this.roll += (targetRoll - this.roll) * Math.min(1, dt * 4.8);
      this.heading += this.roll * 1.15 * dt;

      const kbPitch = (input.back ? 1 : 0) - (input.forward ? 1 : 0); // W=dive slightly, S=pull up (intuitive!)
      const pitchInput = kbPitch !== 0 ? kbPitch : Math.max(-1, Math.min(1, input.analogPitch ?? 0));
      const targetPitch = Math.max(-0.75, Math.min(0.65, this.pitch + pitchInput * 0.95 * dt));
      if (Math.abs(pitchInput) < 0.05) {
        // Gentle auto-level
        this.pitch += (-0.02 - this.pitch) * Math.min(1, dt * 1.6);
      } else {
        this.pitch = targetPitch;
      }

      const targetSpeed = input.boost ? 96 : input.airbrake ? 22 : 46;
      this.speed += (targetSpeed - this.speed) * Math.min(1, dt * 2.8);

      const fwdX = Math.sin(this.heading) * Math.cos(this.pitch);
      const fwdY = Math.sin(this.pitch);
      const fwdZ = -Math.cos(this.heading) * Math.cos(this.pitch);

      let vy = fwdY * this.speed;
      if (input.up) vy += input.boost ? 34 : 20;
      if (input.down) vy -= input.boost ? 34 : 20;

      // Real Seoul wind subtle drift at altitude
      const windMul = 0.25;
      this.x += (fwdX * this.speed + weather.windVecX * windMul) * dt;
      this.z += (fwdZ * this.speed + weather.windVecZ * windMul) * dt;
      this.y += vy * dt;
    } else {
      // Free hover drone mode — inspect every neighborhood alley & landmark smoothly
      const moveHeading = this.heading + input.yawOffset;
      this.roll *= Math.max(0, 1 - dt * 6);
      this.pitch = Math.max(-1.0, Math.min(0.7, -input.pitchOffset * 0.85));

      const moveSpeed = input.boost ? 92 : input.airbrake ? 14 : 38;
      let mx = 0, mz = 0, my = 0;
      const fx = Math.sin(moveHeading), fz = -Math.cos(moveHeading);
      const rx = Math.cos(moveHeading), rz = Math.sin(moveHeading);
      if (input.forward) { mx += fx; mz += fz; }
      if (input.back) { mx -= fx; mz -= fz; }
      if (input.right) { mx += rx; mz += rz; }
      if (input.left) { mx -= rx; mz -= rz; }
      if (mx === 0 && mz === 0 && (Math.abs(input.analogRoll ?? 0) > 0.05 || Math.abs(input.analogPitch ?? 0) > 0.05)) {
        const ax = input.analogRoll ?? 0;
        const ay = -(input.analogPitch ?? 0); // joystick up = forward
        mx += fx * ay + rx * ax;
        mz += fz * ay + rz * ax;
      }
      if (input.up) my += moveSpeed * 0.72;
      if (input.down) my -= moveSpeed * 0.72;

      const mLen = Math.hypot(mx, mz);
      if (mLen > 0) {
        mx = (mx / mLen) * moveSpeed;
        mz = (mz / mLen) * moveSpeed;
      }
      this.speed = Math.hypot(mx, my, mz);
      this.x += mx * dt;
      this.z += mz * dt;
      this.y += my * dt;
    }

    const [cx, cz] = sampler.clampToWorld(this.x, this.z, 100);
    this.x = cx;
    this.z = cz;

    // Ground & Han River safety floor (still allows diving low under bridge arches!)
    const gY = Math.max(sampler.meta.waterLevel + 3.0, sampler.sampleTerrain(this.x, this.z));
    if (this.y < gY + 3.5) {
      this.y = gY + 3.5;
      if (this.pitch < 0) this.pitch = 0.02;
    }
    if (this.y > 950) this.y = 950;

    // Update glider avatar
    avatar.root.position.set(this.x, this.y, this.z);
    avatar.root.rotation.order = 'YXZ';
    avatar.root.rotation.y = -this.heading;
    avatar.root.rotation.x = this.pitch;
    avatar.root.rotation.z = -this.roll;
    avatar.update(input.boost, this.subMode === 'glider', this.roll, this.pitch);
  }
}
