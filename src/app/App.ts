import { GAME_OVER_MS, SCENE_DURATION_MS } from '../config/constants.ts';
import { SceneManager } from '../game/SceneManager.ts';
import type { Scene, SceneId } from '../screens/Scene.ts';
import { GameScene } from '../screens/GameScene.ts';
import { Backdrop } from '../game/Backdrop.ts';
import { TimedScene } from '../screens/TimedScene.ts';
import { HighScoreScene } from '../screens/HighScoreScene.ts';
import { EntryScene } from '../screens/EntryScene.ts';
import { TitleScene } from '../screens/TitleScene.ts';
import { ScoreBonusScene } from '../screens/ScoreBonusScene.ts';
import { BLOOM_SCALES, PIXEL_RATIOS, Renderer } from '../scene/Renderer.ts';
import { FpsCounter } from '../ui/FpsCounter.ts';
import { DebugPanel } from '../ui/DebugPanel.ts';
import { saveSettings, settings } from '../config/settings.ts';
import { hueShift } from '../trench/Hue.ts';
import { difficulty } from '../game/Difficulty.ts';
import { HUE_ROTATE_DEG_PER_S } from '../config/constants.ts';
import { fadeSmooth } from '../trench/TrenchMaterial.ts';
import { TERRAIN_PRESETS, setTerrainPreset } from '../trench/TrenchPath.ts';
import { bumpObstacles } from '../trench/Obstacles.ts';
import { bus } from '../core/EventBus.ts';
import { AudioEventTrigger } from '../audio/AudioEventTrigger.ts';
import { audio, director, setMusic, updateAtmos, updateMusic } from '../audio/audio.ts';
import { Preloader } from '../ui/Preloader.ts';

export class App {
  private readonly renderer = new Renderer();
  private readonly backdrop = new Backdrop(this.renderer);
  private readonly fps = new FpsCounter();
  private readonly audioEvents = new AudioEventTrigger(bus, director);
  /** Scene flow: loading (once) -> highScore -> gameTitle -> highScore ... Enter starts Game; Escape ends it. */
  private readonly scenes = new SceneManager({
    loading: new TimedScene({ durationMs: SCENE_DURATION_MS, next: 'highScore' }),
    highScore: new HighScoreScene(),
    gameTitle: new TitleScene(),
    game: new GameScene(this.renderer, this.backdrop),
    gameOver: new TimedScene({ durationMs: GAME_OVER_MS, next: 'scoreBonus' }),
    scoreBonus: new ScoreBonusScene(),
    entry: new EntryScene(),
  } satisfies Record<SceneId, Scene>);
  private lastMs = 0;
  private readonly preloader = new Preloader();
  private showDifficulty: (text: string) => void = () => {};

  public async start(): Promise<void> {
    // Every sound is downloaded before the loading curtain goes, so nothing plays late.
    await audio.preload(this.preloader.track);
    audio.loadBackground();
    setMusic(true);
    await this.preloader.finish();
    this.audioEvents.attach();
    const panel = new DebugPanel();
    setTerrainPreset(settings.terrainPreset);
    panel.addSlider('Hue', 0, 360, 0, (deg) => {
      hueShift.value = (deg * Math.PI) / 180;
    });
    panel.addCheckbox('Smooth far fade', settings.smoothFade, (checked) => {
      settings.smoothFade = checked;
      fadeSmooth.value = checked ? 1 : 0;
      saveSettings();
    });
    panel.addCheckbox('Immortal', settings.immortal, (checked) => {
      settings.immortal = checked;
      saveSettings();
    });
    this.showDifficulty = panel.addReadout('Difficulty');
    let manual = 1;
    panel.addCheckbox('Fix difficulty', false, (checked) => {
      difficulty.fixed = checked ? manual : null;
    });
    panel.addSlider('Fixed level (0-2)', 0, 2, manual, (v) => {
      manual = v;
      if (difficulty.fixed !== null) difficulty.fixed = v;
    }, 0.05);
    panel.addCheckbox('Invert up/down', settings.invertY, (checked) => {
      settings.invertY = checked;
      saveSettings();
    });
    panel.addSelect('Terrain', TERRAIN_PRESETS.map((p) => p.name), settings.terrainPreset, (index) => {
      settings.terrainPreset = index;
      setTerrainPreset(index);
      saveSettings();
    });
    panel.addCheckbox('Barriers', settings.obstacles, (checked) => {
      settings.obstacles = checked;
      bumpObstacles();
      saveSettings();
    });
    panel.addSlider('Barrier min wall m', 30, 80, settings.obstacleMinWall, (v) => {
      settings.obstacleMinWall = v;
      bumpObstacles();
      saveSettings();
    });
    panel.addSlider('Barrier spacing m', 60, 300, settings.obstacleSpacing, (v) => {
      settings.obstacleSpacing = v;
      bumpObstacles();
      saveSettings();
    }, 10);
    panel.addSlider('Barrier density', 0.1, 1, settings.obstacleDensity, (v) => {
      settings.obstacleDensity = v;
      bumpObstacles();
      saveSettings();
    }, 0.05);
    panel.addCheckbox('Tunnels', settings.tunnels, (checked) => {
      settings.tunnels = checked;
      bumpObstacles();
      saveSettings();
    });
    panel.addSlider('Tunnel chance', 0.05, 1, settings.tunnelChance, (v) => {
      settings.tunnelChance = v;
      bumpObstacles();
      saveSettings();
    }, 0.05);
    panel.addSlider('Tunnel gap width m', 8, 26, settings.tunnelGapWidth, (v) => {
      settings.tunnelGapWidth = v;
      bumpObstacles();
      saveSettings();
    });
    panel.addSlider('Tunnel gap height m', 8, 30, settings.tunnelGapHeight, (v) => {
      settings.tunnelGapHeight = v;
      bumpObstacles();
      saveSettings();
    });
    panel.addSlider('Tunnel length m', 40, 300, settings.tunnelLength, (v) => {
      settings.tunnelLength = v;
      bumpObstacles();
      saveSettings();
    }, 10);
    panel.addCheckbox('Bloom (glow layer)', settings.bloom, (checked) => {
      settings.bloom = checked;
      saveSettings();
    });
    panel.addSelect('Bloom scale', BLOOM_SCALES.map(String), BLOOM_SCALES.indexOf(settings.bloomScale), (index) => {
      settings.bloomScale = BLOOM_SCALES[index];
      saveSettings();
      this.renderer.applyResolution();
    });
    panel.addSelect('Pixel ratio', PIXEL_RATIOS.map(String), PIXEL_RATIOS.indexOf(settings.pixelRatio), (index) => {
      settings.pixelRatio = PIXEL_RATIOS[index];
      saveSettings();
      this.renderer.applyResolution();
    });
    panel.addSlider('Bloom strength', 0.2, 3, settings.bloomStrength, (v) => {
      settings.bloomStrength = v;
      saveSettings();
    }, 0.1);
    panel.addSlider('Bloom radius', 0, 1, settings.bloomRadius, (v) => {
      settings.bloomRadius = v;
      saveSettings();
    }, 0.05);
    panel.addCheckbox('Distant silhouettes', settings.silhouettes, (checked) => {
      settings.silhouettes = checked;
      saveSettings();
    });
    panel.addCheckbox('Turrets', settings.turrets, (checked) => {
      settings.turrets = checked;
      saveSettings();
    });
    panel.addSlider('Turret range m', 80, 500, settings.turretRange, (v) => {
      settings.turretRange = v;
      saveSettings();
    }, 10);
    panel.addSlider('Turret spacing m', 12, 120, settings.turretSpacing, (v) => {
      settings.turretSpacing = v;
      saveSettings();
    }, 2);
    panel.addSlider('Turret chance', 0.1, 1, settings.turretChance, (v) => {
      settings.turretChance = v;
      saveSettings();
    }, 0.05);
    panel.addSlider('Turret health', 5, 400, settings.turretHp, (v) => {
      settings.turretHp = v;
      saveSettings();
    }, 5);
    panel.addSlider('Turret bolt damage', 1, 30, settings.turretBoltDamage, (v) => {
      settings.turretBoltDamage = v;
      saveSettings();
    });
    panel.addSlider('Turret fire rate', 1, 12, settings.turretFireRate, (v) => {
      settings.turretFireRate = v;
      saveSettings();
    });
    panel.addSlider('Turret accuracy', 0, 1, settings.turretAccuracy, (v) => {
      settings.turretAccuracy = v;
      saveSettings();
    }, 0.02);
    panel.addSlider('Turret tracking', 0, 1, settings.turretTracking, (v) => {
      settings.turretTracking = v;
      saveSettings();
    }, 0.05);
    panel.addCheckbox('Wall turrets', settings.wallTurrets, (checked) => {
      settings.wallTurrets = checked;
      saveSettings();
    });
    panel.addSlider('Wall turret interval m', 20, 100, settings.wallTurretInterval, (v) => {
      settings.wallTurretInterval = v;
      saveSettings();
    }, 2);
    panel.addSlider('Wall turret rows', 1, 4, settings.wallTurretRows, (v) => {
      settings.wallTurretRows = v;
      saveSettings();
    });
    panel.addSlider('Turret zone chance', 0, 1, settings.zoneTurretChance, (v) => {
      settings.zoneTurretChance = v;
      bumpObstacles();
      saveSettings();
    }, 0.05);
    panel.addSlider('Quiet zone chance', 0, 1, settings.zoneQuietChance, (v) => {
      settings.zoneQuietChance = v;
      bumpObstacles();
      saveSettings();
    }, 0.05);
    panel.addSlider('Zone length m', 100, 600, settings.zoneLength, (v) => {
      settings.zoneLength = v;
      bumpObstacles();
      saveSettings();
    }, 20);
    panel.addSlider('Lateral guidance', 0, 1, settings.guidance, (v) => {
      settings.guidance = v;
      saveSettings();
    }, 0.05);
    panel.addSlider('Bank per m/s °', 0, 6, settings.bankPerSpeed, (v) => {
      settings.bankPerSpeed = v;
      saveSettings();
    }, 0.1);
    panel.addSlider('Max bank °', 0, 90, settings.maxBank, (v) => {
      settings.maxBank = v;
      saveSettings();
    });
    panel.addSlider('Bank response', 1, 30, settings.bankResponse, (v) => {
      settings.bankResponse = v;
      saveSettings();
    });
    window.addEventListener('keydown', (event) => {
      if (!event.repeat) this.scenes.key(event.code);
    });
    const params = new URLSearchParams(location.search);
    if (!params.has('game')) this.backdrop.start(1);
    this.scenes.go(params.has('game') ? 'game' : 'loading');
    requestAnimationFrame(this.frame);
  }

  private readonly frame = (nowMs: number): void => {
    requestAnimationFrame(this.frame);
    const dt = this.lastMs === 0 ? 0 : Math.min((nowMs - this.lastMs) / 1000, 0.1);
    this.lastMs = nowMs;
    hueShift.value = (hueShift.value + HUE_ROTATE_DEG_PER_S * dt * Math.PI / 180) % (2 * Math.PI);
    this.scenes.update(dt);
    director.update(dt);
    updateMusic();
    updateAtmos(dt);
    this.backdrop.update(dt);
    this.showDifficulty(`${difficulty.level.toFixed(2)}${difficulty.fixed !== null ? ' (fixed)' : ''}`);
    this.renderer.render();
    this.fps.tick(nowMs);
  };
}
