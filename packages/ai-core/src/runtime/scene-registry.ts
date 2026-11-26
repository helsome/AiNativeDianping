import {
  assertSceneManifest,
  summarizeScene,
  type SceneManifest,
  type SceneManifestSummary,
} from './scene-manifest.js';

export class SceneRegistrationError extends Error {
  readonly code = 'scene_registration';
  readonly status = 500;
  readonly sceneId: string;

  constructor(sceneId: string, message: string) {
    super(message);
    this.name = 'SceneRegistrationError';
    this.sceneId = sceneId;
  }
}

export class SceneNotFoundError extends Error {
  readonly code = 'scene_not_found';
  readonly status = 404;
  readonly sceneId: string;

  constructor(sceneId: string) {
    super(`Scene ${sceneId} is not registered`);
    this.name = 'SceneNotFoundError';
    this.sceneId = sceneId;
  }
}

/**
 * Declarative scene catalog. Every AI capability mounts here; the runtime never
 * special-cases a scene id.
 */
export class SceneRegistry {
  private readonly scenes = new Map<string, SceneManifest>();

  register(manifest: SceneManifest): this {
    const validated = assertSceneManifest(manifest);
    if (this.scenes.has(validated.sceneId)) {
      throw new SceneRegistrationError(
        validated.sceneId,
        `Scene ${validated.sceneId} is already registered`,
      );
    }
    this.scenes.set(validated.sceneId, validated);
    return this;
  }

  registerAll(manifests: readonly SceneManifest[]): this {
    for (const manifest of manifests) this.register(manifest);
    return this;
  }

  has(sceneId: string): boolean {
    return this.scenes.has(sceneId);
  }

  get(sceneId: string): SceneManifest {
    const manifest = this.scenes.get(sceneId);
    if (manifest === undefined) throw new SceneNotFoundError(sceneId);
    return manifest;
  }

  list(): SceneManifest[] {
    return [...this.scenes.values()];
  }

  summaries(): SceneManifestSummary[] {
    return this.list().map(summarizeScene);
  }

  get size(): number {
    return this.scenes.size;
  }
}
