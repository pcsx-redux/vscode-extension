'use strict'

// The example games of the Madnight Engine as templates. A project has the
// engine as a submodule, and its own files are a copy of one of the engine's
// templates, so nothing of the engine is shipped with the extension.

const engine = {
  url: 'https://github.com/Forceh91/psyqo-madnight-engine.git',
  release: 'v2.3.0',
  // The commit of that release.
  commit: '582aa650fb268111fddb4c6757e371a7fce7f638'
}

const docs = 'https://forceh91.github.io/psyqo-madnight-engine/'

// "assets" ones have models and textures, which take Python to pack.
const examples = [
  {
    directory: 'hud-menu',
    name: 'HUD and Menu',
    description: 'A main menu, and a second scene with a HUD on it.',
    page: 'api/ui'
  },
  {
    directory: 'game-object',
    name: 'Game Object',
    description:
      'A character in a 3D scene, with a fixed camera, one that follows him and one you move yourself.',
    page: 'api/core',
    assets: true
  },
  {
    directory: 'animated-object',
    name: 'Animated Object',
    description:
      'The same character and cameras, with a walk animation to start and stop.',
    page: 'api/mesh-and-animation',
    assets: true
  },
  {
    directory: 'billboards-particles',
    name: 'Billboards and Particles',
    description:
      'A fire and falling snow made of particles, and a flat shape that always faces the camera.',
    page: 'api/core#particleemitter'
  }
].map((example) => ({
  ...example,
  id: 'madnight_' + example.directory.replaceAll('-', '_'),
  assets: example.assets === true,
  url: docs + example.page
}))

exports.engine = engine
exports.site = docs
exports.examples = examples
