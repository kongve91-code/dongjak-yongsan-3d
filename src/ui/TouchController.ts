export interface TouchState {
  active: boolean;
  joyX: number; // -1 (left) to +1 (right)
  joyY: number; // -1 (up/forward) to +1 (down/back/brake)
  boost: boolean;
  up: boolean;
  down: boolean;
}

export class TouchController {
  readonly state: TouchState = {
    active: false,
    joyX: 0,
    joyY: 0,
    boost: false,
    up: false,
    down: false,
  };

  private readonly root: HTMLElement;
  private readonly joyZone: HTMLElement;
  private readonly joyKnob: HTMLElement;
  private readonly btnBoost: HTMLButtonElement;
  private readonly btnUp: HTMLButtonElement;
  private readonly btnDown: HTMLButtonElement;
  private readonly btnBell: HTMLButtonElement;

  private joyPointerId: number | null = null;
  private joyCenterX = 0;
  private joyCenterY = 0;
  private readonly joyMaxRadius = 46;

  constructor(
    onUnlockAudio: () => void,
    onBellOrSubMode: () => void
  ) {
    this.root = document.getElementById('touch-controls')!;
    this.joyZone = document.getElementById('touch-joy-zone')!;
    this.joyKnob = document.getElementById('touch-joy-knob')!;
    this.btnBoost = document.getElementById('btn-touch-boost') as HTMLButtonElement;
    this.btnUp = document.getElementById('btn-touch-up') as HTMLButtonElement;
    this.btnDown = document.getElementById('btn-touch-down') as HTMLButtonElement;
    this.btnBell = document.getElementById('btn-touch-bell') as HTMLButtonElement;

    this.refreshVisibility();
    window.addEventListener('resize', () => this.refreshVisibility());
    // Reveal touch pad seamlessly if a user actually touches a convertible/tablet screen
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch' && !this.state.active) {
          this.state.active = true;
          this.root.classList.remove('hidden');
        }
      },
      { passive: true }
    );

    // Multi-touch independent virtual joystick tracking via pointerId
    this.joyZone.addEventListener('pointerdown', (e) => {
      if (this.joyPointerId !== null) return;
      e.stopPropagation();
      e.preventDefault();
      onUnlockAudio();
      this.joyPointerId = e.pointerId;
      this.joyZone.setPointerCapture?.(e.pointerId);
      const rect = this.joyZone.getBoundingClientRect();
      this.joyCenterX = rect.left + rect.width * 0.5;
      this.joyCenterY = rect.top + rect.height * 0.5;
      this.updateJoyFromPoint(e.clientX, e.clientY);
    });

    this.joyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      e.stopPropagation();
      e.preventDefault();
      this.updateJoyFromPoint(e.clientX, e.clientY);
    });

    const releaseJoy = (e: PointerEvent) => {
      if (e.pointerId !== this.joyPointerId) return;
      e.stopPropagation();
      this.joyPointerId = null;
      this.state.joyX = 0;
      this.state.joyY = 0;
      this.joyKnob.style.transform = 'translate(-50%, -50%)';
    };
    this.joyZone.addEventListener('pointerup', releaseJoy);
    this.joyZone.addEventListener('pointercancel', releaseJoy);

    // Hold buttons with independent pointer capture
    const bindHold = (btn: HTMLButtonElement, key: 'boost' | 'up' | 'down') => {
      const activeIds = new Set<number>();
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onUnlockAudio();
        activeIds.add(e.pointerId);
        btn.setPointerCapture?.(e.pointerId);
        this.state[key] = true;
        btn.classList.add('pressed');
      });
      const end = (e: PointerEvent) => {
        if (!activeIds.has(e.pointerId)) return;
        e.stopPropagation();
        activeIds.delete(e.pointerId);
        if (activeIds.size === 0) {
          this.state[key] = false;
          btn.classList.remove('pressed');
        }
      };
      btn.addEventListener('pointerup', end);
      btn.addEventListener('pointercancel', end);
    };

    bindHold(this.btnBoost, 'boost');
    bindHold(this.btnUp, 'up');
    bindHold(this.btnDown, 'down');

    this.btnBell.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      onUnlockAudio();
      this.btnBell.classList.add('pressed');
      onBellOrSubMode();
    });
    const bellUp = () => this.btnBell.classList.remove('pressed');
    this.btnBell.addEventListener('pointerup', bellUp);
    this.btnBell.addEventListener('pointercancel', bellUp);
  }

  private updateJoyFromPoint(clientX: number, clientY: number) {
    let dx = clientX - this.joyCenterX;
    let dy = clientY - this.joyCenterY;
    const dist = Math.hypot(dx, dy);
    if (dist > this.joyMaxRadius) {
      dx = (dx / dist) * this.joyMaxRadius;
      dy = (dy / dist) * this.joyMaxRadius;
    }
    const nx = dx / this.joyMaxRadius;
    const ny = dy / this.joyMaxRadius;
    // Small deadzone for clean straight-line riding
    this.state.joyX = Math.abs(nx) < 0.08 ? 0 : nx;
    this.state.joyY = Math.abs(ny) < 0.08 ? 0 : ny;
    this.joyKnob.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
  }

  setModeLabels(mode: 'bicycle' | 'flight', flightSub: 'glider' | 'drone') {
    if (mode === 'bicycle') {
      this.btnBoost.textContent = '⚡ 스프린트';
      this.btnUp.textContent = '▲ 점프';
      this.btnDown.textContent = '▼ 브레이크';
      this.btnBell.textContent = '🔔 벨';
    } else {
      this.btnBoost.textContent = '⚡ 부스트';
      this.btnUp.textContent = '▲ 상승';
      this.btnDown.textContent = '▼ 하강';
      this.btnBell.textContent = flightSub === 'glider' ? '🚁 드론' : '🪽 글라이더';
    }
  }

  refreshVisibility() {
    // Only auto-show touch controls on true mobile/tablet viewports (NOT desktop touchscreen laptops!)
    const isCoarseOnly =
      window.matchMedia?.('(pointer: coarse)').matches === true &&
      window.matchMedia?.('(any-pointer: fine)').matches !== true;
    const isMobileTouch = window.innerWidth <= 860 || isCoarseOnly;
    this.state.active = isMobileTouch;
    this.root.classList.toggle('hidden', !isMobileTouch);
  }
}
