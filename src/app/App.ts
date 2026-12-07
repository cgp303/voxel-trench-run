import { GAME_OVER_MS, SCENE_DURATION_MS } from '../config/constants.ts';
import { SceneManager } from '../game/SceneManager.ts';
import type { Scene, SceneId } from '../screens/Scene.ts';
import { GameScene } from '../screens/GameScene.ts';
import { TimedScene } from '../screens/TimedScene.ts';
import { Renderer } from '../scene/Renderer.ts';
import { FpsCounter } from '../ui/FpsCounter.ts';
import { DebugPanel } from '../ui/DebugPanel.ts';
import { saveSettings, settings } from '../config/settings.ts';
import { hueShift } from '../trench/Hue.ts';
import { fadeSmooth } from '../trench/TrenchMaterial.ts';
import { TERRAIN_PRESETS, setTerrainPreset } from '../trench/TrenchPath.ts';

export class App {
  private readonly renderer = new Renderer();
  private readonly fps = new FpsCounter();
  /** Scene flow: loading (once) -> highScore -> gameTitle -> highScore ... Space starts Game; Escape ends it. */
  private readonly scenes = new SceneManager({
    loading: new TimedScene({ durationMs: SCENE_DURATION_MS, next: 'highScore' }),
    highScore: new TimedScene({ durationMs: SCENE_DURATION_MS, next: 'gameTitle', keys: { Space: 'game' } }),
    gameTitle: new TimedScene({ durationMs: SCENE_DURATION_MS, next: 'highScore', keys: { Space: 'game' } }),
    game: new GameScene(this.renderer),
    gameOver: new TimedScene({ durationMs: GAME_OVER_MS, next: 'highScore' }),
  } satisfies Record<SceneId, Scene>);
  private lastMs = 0;

  public start(): void {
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
    panel.addCheckbox('Invert up/down', settings.invertY, (checked) => {
      settings.invertY = checked;
      saveSettings();
    });
    panel.addSelect('Terrain', TERRAIN_PRESETS.map((p) => p.name), settings.terrainPreset, (index) => {
      settings.terrainPreset = index;
      setTerrainPreset(index);
      saveSettings();
    });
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
    this.scenes.go(new URLSearchParams(location.search).has('game') ? 'game' : 'loading');
    requestAnimationFrame(this.frame);
  }

  private readonly frame = (nowMs: number): void => {
    requestAnimationFrame(this.frame);
    const dt = this.lastMs === 0 ? 0 : Math.min((nowMs - this.lastMs) / 1000, 0.1);
    this.lastMs = nowMs;
    this.scenes.update(dt);
    this.renderer.render();
    this.fps.tick(nowMs);
  };
}
