import {
  BehaviorMode,
  DisplayWorkArea,
  LoadedMod,
  MoodTag,
  PetState,
  PresetBehavior
} from '../../shared/types';
import { PetRenderer } from './ChromaSpriteRenderer';

export interface StateMachineCallbacks {
  onSpeak: (text: string, durationMs?: number) => void;
  onMoveWindow: (x: number, y: number) => void;
  onSaveWindow: (x: number, y: number) => void;
}

export class PetStateMachine {
  private readonly renderer: PetRenderer;
  private readonly callbacks: StateMachineCallbacks;
  private mod: LoadedMod | null = null;
  private mode: BehaviorMode = 'auto';
  private state: PetState = 'idle';

  private winX = 0;
  private winY = 0;
  private winW = 440;
  private winH = 460;
  private workArea: DisplayWorkArea['workArea'] = { x: 0, y: 0, width: 1920, height: 1040 };

  private walkDir: -1 | 1 = -1;
  private stateTimerMs = 0;
  private nextActionInMs = 5000;
  private idleSinceInteractionMs = 0;
  private boredShownInCycle = false;

  private chatterTimerMs = 0;
  private autoChatterEnabled = true;
  private autoChatterIntervalMs = 45000;

  private vy = 0;
  private dragTilt = 0;
  private timedOverrideMs = 0;
  private lastSentX: number | null = null;
  private lastSentY: number | null = null;
  private lastVariantKey = '';

  constructor(renderer: PetRenderer, callbacks: StateMachineCallbacks) {
    this.renderer = renderer;
    this.callbacks = callbacks;
  }

  setMod(mod: LoadedMod): void {
    this.mod = mod;
    this.idleSinceInteractionMs = 0;
    this.boredShownInCycle = false;
    this.lastVariantKey = '';
    this.applyModeBaseState();
  }

  setWindowMetrics(
    x: number,
    y: number,
    width: number,
    height: number,
    workArea: DisplayWorkArea['workArea']
  ): void {
    this.winX = x;
    this.winY = y;
    this.winW = width;
    this.winH = height;
    this.workArea = workArea;
  }

  setBehaviorMode(mode: BehaviorMode): void {
    this.mode = mode;
    this.timedOverrideMs = 0;
    this.noteInteraction();
    this.applyModeBaseState();
  }

  setAutoChatter(enabled: boolean, intervalSec: number): void {
    this.autoChatterEnabled = enabled;
    this.autoChatterIntervalMs = Math.max(10, intervalSec) * 1000;
  }

  noteInteraction(): void {
    this.idleSinceInteractionMs = 0;
    this.boredShownInCycle = false;
  }

  getState(): PetState {
    return this.state;
  }

  getWindowPos(): { x: number; y: number } {
    return { x: this.winX, y: this.winY };
  }

  private emitMoveWindow(x: number, y: number): void {
    const ix = Math.round(x) || 0;
    const iy = Math.round(y) || 0;
    if (ix === this.lastSentX && iy === this.lastSentY) return;
    this.lastSentX = ix;
    this.lastSentY = iy;
    this.callbacks.onMoveWindow(ix, iy);
  }

  private playStateAnimation(state: PetState): void {
    const variants = this.mod?.character.stateVariants?.[state];
    if (variants && variants.length > 0) {
      const choices =
        variants.length > 1
          ? variants.filter((k) => k !== this.lastVariantKey)
          : variants;
      const picked = this.pickRandom(choices);
      this.lastVariantKey = picked;
      this.renderer.setAnimation('custom', picked);
      return;
    }
    this.renderer.setAnimation(state);
  }

  beginDrag(): void {
    this.noteInteraction();
    this.timedOverrideMs = 0;
    this.vy = 0;
    this.state = 'dragged';
    this.playStateAnimation('dragged');

    if (this.mod?.persona.dragLines.length) {
      const line = this.pickRandom(this.mod.persona.dragLines);
      this.callbacks.onSpeak(line, 3200);
    }
  }

  updateDrag(nextX: number, nextY: number, deltaX: number): void {
    this.winX = nextX;
    this.winY = nextY;
    const targetTilt = Math.max(-18, Math.min(18, deltaX * 0.9));
    this.dragTilt = this.dragTilt * 0.65 + targetTilt * 0.35;
    this.renderer.setTilt(this.dragTilt);
    this.emitMoveWindow(this.winX, this.winY);
  }

  endDrag(workArea: DisplayWorkArea['workArea']): void {
    this.workArea = workArea;
    this.dragTilt = 0;
    this.renderer.setTilt(0);

    const floorY = this.getFloorY();
    if (this.winY < floorY - 4) {
      this.state = 'falling';
      this.vy = 120;
      this.playStateAnimation('falling');
    } else {
      this.winY = floorY;
      this.emitMoveWindow(this.winX, this.winY);
      this.callbacks.onSaveWindow(Math.round(this.winX) || 0, Math.round(this.winY) || 0);
      this.applyModeBaseState();
    }
  }

  pat(): void {
    if (this.state === 'dragged' || this.state === 'falling') return;
    this.noteInteraction();
    this.state = 'pat';
    this.timedOverrideMs = 2800;
    this.playStateAnimation('pat');
    if (this.mod?.persona.patLines.length) {
      this.callbacks.onSpeak(this.pickRandom(this.mod.persona.patLines), 3600);
    }
  }

  reactToMood(mood: MoodTag, actionId?: string): void {
    this.noteInteraction();
    if (actionId && this.mod) {
      const preset = this.mod.behaviors.find((b) => b.id === actionId);
      if (preset) {
        this.triggerPreset(preset, false);
        return;
      }
    }

    const moodClips = this.mod?.persona.moodAnimations?.[mood];
    if (moodClips && moodClips.length > 0) {
      const picked = this.pickRandom(moodClips);
      this.state = mood === 'sleepy' ? 'sleep' : mood === 'bored' ? 'bored' : 'custom';
      this.timedOverrideMs = 4500;
      this.renderer.setAnimation('custom', picked);
      return;
    }

    const fallbackState: PetState =
      this.mod?.persona.moodMap?.[mood] ??
      (mood === 'sleepy'
        ? 'sleep'
        : mood === 'bored'
          ? 'bored'
          : mood === 'happy'
            ? 'pat'
            : 'talk');
    this.state = fallbackState;
    this.timedOverrideMs = 3800;
    this.playStateAnimation(fallbackState);
  }

  triggerPreset(behavior: PresetBehavior, speakDefaultLine = true): void {
    this.noteInteraction();
    this.state = behavior.state;
    this.timedOverrideMs = behavior.durationMs ?? 4500;
    if (behavior.customAnimKey) {
      this.renderer.setAnimation('custom', behavior.customAnimKey);
    } else {
      this.playStateAnimation(behavior.state);
    }
    if (speakDefaultLine && behavior.line) {
      this.callbacks.onSpeak(behavior.line, Math.max(3000, this.timedOverrideMs));
    }
  }

  tick(dtMs: number): void {
    this.renderer.update(dtMs);

    if (this.state === 'dragged') {
      this.renderer.render();
      return;
    }

    if (this.state === 'falling') {
      const dtSec = dtMs / 1000;
      this.vy += 1750 * dtSec;
      this.winY += this.vy * dtSec;
      const floorY = this.getFloorY();
      if (this.winY >= floorY) {
        this.winY = floorY;
        this.vy = 0;
        this.emitMoveWindow(this.winX, this.winY);
        this.callbacks.onSaveWindow(Math.round(this.winX) || 0, Math.round(this.winY) || 0);
        this.state = 'land';
        this.timedOverrideMs = 450;
        this.playStateAnimation('land');
      } else {
        this.emitMoveWindow(this.winX, this.winY);
      }
      this.renderer.render();
      return;
    }

    if (this.timedOverrideMs > 0) {
      this.timedOverrideMs -= dtMs;
      if (this.timedOverrideMs <= 0) {
        this.applyModeBaseState();
      }
      this.renderer.render();
      return;
    }

    this.idleSinceInteractionMs += dtMs;

    if (this.mode === 'auto') {
      this.tickAutoBehavior(dtMs);
    } else if (this.mode === 'stay') {
      this.tickStayBehavior(dtMs);
    }

    if (this.autoChatterEnabled && this.mode !== 'sleep' && this.mod?.persona.randomLines.length) {
      this.chatterTimerMs += dtMs;
      if (this.chatterTimerMs >= this.autoChatterIntervalMs) {
        this.chatterTimerMs = 0;
        this.callbacks.onSpeak(this.pickRandom(this.mod.persona.randomLines), 4600);
      }
    }

    this.renderer.render();
  }

  private tickStayBehavior(dtMs: number): void {
    this.stateTimerMs += dtMs;
    const boredAt = this.mod?.character.idleToBoredMs ?? 24000;
    const hasBored = Boolean(this.mod?.character.animations.bored);

    if (
      hasBored &&
      !this.boredShownInCycle &&
      this.idleSinceInteractionMs >= boredAt &&
      this.state === 'idle'
    ) {
      this.boredShownInCycle = true;
      this.stateTimerMs = 0;
      this.state = 'bored';
      this.playStateAnimation('bored');
      this.nextActionInMs = 5500;
      return;
    }

    if (this.stateTimerMs >= this.nextActionInMs) {
      this.stateTimerMs = 0;
      this.state = 'idle';
      this.playStateAnimation('idle');
      this.nextActionInMs = 5000 + Math.random() * 4000;
    }
  }

  private tickAutoBehavior(dtMs: number): void {
    this.stateTimerMs += dtMs;

    if (this.state === 'walk') {
      const speedPxPerSec = this.mod?.character.walkSpeedPx ?? 48;
      const minX = this.workArea.x - 40;
      const maxX = Math.max(minX + 10, this.workArea.x + this.workArea.width - this.winW + 40);
      this.winX += this.walkDir * speedPxPerSec * (dtMs / 1000);

      if (this.winX <= minX) {
        this.winX = minX;
        this.walkDir = 1;
        this.renderer.setFacing('right');
      } else if (this.winX >= maxX) {
        this.winX = maxX;
        this.walkDir = -1;
        this.renderer.setFacing('left');
      }
      this.emitMoveWindow(this.winX, this.winY);
    }

    const boredAt = this.mod?.character.idleToBoredMs ?? 22000;
    const sleepAt = this.mod?.character.idleToSleepMs ?? 45000;
    const hasBored = Boolean(this.mod?.character.animations.bored);

    if (
      hasBored &&
      !this.boredShownInCycle &&
      this.idleSinceInteractionMs >= boredAt &&
      this.state === 'idle'
    ) {
      this.boredShownInCycle = true;
      this.stateTimerMs = 0;
      this.state = 'bored';
      this.playStateAnimation('bored');
      this.nextActionInMs = 5500;
      return;
    }

    if (this.stateTimerMs >= this.nextActionInMs) {
      this.stateTimerMs = 0;

      if (this.idleSinceInteractionMs >= sleepAt) {
        // After long inactivity, alternate between sleeping and slow bottom-edge gliding
        if (this.state === 'sleep' || Math.random() < 0.45) {
          this.state = 'walk';
          this.walkDir = Math.random() < 0.5 ? -1 : 1;
          this.renderer.setFacing(this.walkDir === 1 ? 'right' : 'left');
          this.playStateAnimation('walk');
          this.nextActionInMs = 4500 + Math.random() * 4500;
        } else {
          this.state = 'sleep';
          this.playStateAnimation('sleep');
          this.nextActionInMs = 7000 + Math.random() * 6000;
        }
        return;
      }

      const roll = Math.random();
      if (roll < 0.36) {
        this.state = 'walk';
        this.walkDir = Math.random() < 0.5 ? -1 : 1;
        this.renderer.setFacing(this.walkDir === 1 ? 'right' : 'left');
        this.playStateAnimation('walk');
        this.nextActionInMs = 3500 + Math.random() * 4000;
      } else if (hasBored && roll < 0.50) {
        this.state = 'bored';
        this.playStateAnimation('bored');
        this.nextActionInMs = 4500 + Math.random() * 2500;
      } else if (roll < 0.85) {
        this.state = 'idle';
        this.playStateAnimation('idle');
        this.nextActionInMs = 4500 + Math.random() * 4500;
      } else {
        this.state = 'sleep';
        this.playStateAnimation('sleep');
        this.nextActionInMs = 6000 + Math.random() * 6000;
      }
    }
  }

  private applyModeBaseState(): void {
    this.stateTimerMs = 0;
    if (this.mode === 'sleep') {
      this.state = 'sleep';
      this.playStateAnimation('sleep');
      return;
    }
    this.state = 'idle';
    this.playStateAnimation('idle');
    this.nextActionInMs = 4500 + Math.random() * 3500;
  }

  private getFloorY(): number {
    return this.workArea.y + this.workArea.height - this.winH + 8;
  }

  private pickRandom<T>(list: T[]): T {
    return list[Math.floor(Math.random() * list.length)];
  }
}
