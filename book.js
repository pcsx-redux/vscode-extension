'use strict'

// The examples of "Learning the PlayStation" (https://learn.consoledev.net) as
// templates. Nothing of the book is shipped with the extension: a project is
// cut out of ps1dev/learn at the commit below when it is created, in the same
// layout, so that the example's own Makefile builds it.

const learn = {
  url: 'https://github.com/ps1dev/learn.git',
  commit: '061a16912b6918bcf27450c573efeda43a7583eb',
  // The nugget commit that learn pins.
  nugget: '06995d3794776d91bfff02720024480cc334c6f8'
}

const chapters = {
  1: { title: 'The machine', page: 'the-machine' },
  2: { title: 'The CPU', page: 'the-cpu' },
  3: { title: 'Boot and the frame', page: 'the-frame' },
  4: { title: 'VRAM and framebuffers', page: 'vram' },
  5: { title: 'Primitives, ordering tables and DMA', page: 'primitives' },
  6: { title: 'Texture pages and palettes', page: 'textures' },
  7: { title: 'The GTE', page: 'gte' },
  8: { title: 'Fixed point', page: 'fixed-point' },
  9: { title: 'CD-ROM', page: 'cdrom' },
  10: { title: 'Sound', page: 'sound' },
  11: { title: 'Controllers', page: 'controllers' },
  12: { title: 'Memory cards', page: 'memory-cards' }
}

// In the order of the book. "disc" examples also build a disc image, which
// takes Python.
const examples = [
  [1, 'tour', 'Times a read from each part of the machine.'],
  [2, 'loops', 'What a few small loops cost per element, in CPU cycles.'],
  [2, 'hiding', 'How much of a load’s wait other instructions can hide.'],
  [3, 'boot', 'The order in which psyqo calls your code, up to the second frame.'],
  [3, 'frames', 'Counts frames and measures how long one lasts.'],
  [3, 'budget', 'What happens when a frame’s work takes longer than a frame.'],
  [4, 'vrammap', 'What is in VRAM, with one buffer and with two.'],
  [5, 'packets', 'One of each kind of shape, and an ordering table built by hand.'],
  [5, 'sending', 'Times three ways of sending triangles.'],
  [5, 'painter', 'Cards turning around a pane of glass, sorted by depth.'],
  [6, 'palettes', 'A crowd of enemies from one texture and several palettes.'],
  [6, 'texcache', 'Times textured rectangles with and without the texture cache.'],
  [6, 'affine', 'Two brick walls, and why a textured quad bends.'],
  [7, 'litcube', 'Two spinning, lit cubes, with the help of the GTE.'],
  [7, 'gtetime', 'Times GTE commands against the same math in C++.'],
  [8, 'costs', 'What fixed-point arithmetic costs, in CPU cycles.'],
  [8, 'divider', 'How far the GTE’s divider is from the right answer.'],
  [8, 'drift', 'Rounding errors piling up in a rotation matrix.'],
  [8, 'precision', 'One spiral in four fixed-point formats.'],
  [9, 'seektime', 'Times the drive, reads and seeks.', { disc: true }],
  [9, 'styles', 'Reads a file from the disc in three coding styles.', { disc: true }],
  [9, 'loader', 'Loads from the disc while the picture moves, then plays a CD track.', { disc: true }],
  [10, 'voices', 'A small synthesizer on the sound chip, played from the pad.'],
  [11, 'pads', 'Reads the controllers, and measures what a poll costs.'],
  [12, 'cardtalk', 'Reads a memory card byte by byte, showing both sides.'],
  [12, 'save', 'Saves and loads a game state on a memory card.']
].map(([number, name, description, options]) => ({
  number,
  name,
  description,
  disc: options?.disc === true,
  chapter: chapters[number]
}))

exports.learn = learn
exports.examples = examples
