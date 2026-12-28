// Two questions that end on one place to start and one page to read. Nothing in
// here depends on VS Code, so that the same questions can be asked on a web
// page: render(element, { onTemplate, onSplashEdit, onPage }).

export const questions = {
  know: {
    text: 'What can you already do?',
    answers: {
      none: 'I have never programmed',
      script: 'Python, JavaScript or similar',
      c: 'C',
      cpp: 'C++',
      console: 'I have programmed other consoles'
    }
  },
  want: {
    text: 'What do you want to do?',
    answers: {
      game2d: 'Make a simple 2D game',
      game3d: 'Make a 3D game',
      learn: 'Learn how the machine works',
      port: 'Port something I already have'
    }
  }
}

const pages = {
  splashedit: {
    title: 'SplashEdit NG',
    url: 'https://github.com/psxsplash/splashedit-ng'
  },
  book: {
    title: 'Learning the PlayStation',
    url: 'https://learn.consoledev.net/'
  },
  machine: {
    title: 'Learning the PlayStation, chapter 1: The machine',
    url: 'https://learn.consoledev.net/the-machine/'
  },
  madnight: {
    title: 'the Madnight Engine documentation',
    url: 'https://forceh91.github.io/psyqo-madnight-engine/getting-started/overview'
  },
  psyqo: {
    title: 'the PSYQo guide',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how'
  },
  sprites: {
    title: 'the SplashEdit NG page on sprites',
    url: 'https://psxsplash.github.io/docs/nightly/editor/sprites/'
  },
  textures: {
    title: 'Learning the PlayStation: texture pages and palettes',
    url: 'https://learn.consoledev.net/textures/'
  },
  controllers: {
    title: 'Learning the PlayStation: controllers',
    url: 'https://learn.consoledev.net/controllers/'
  },
  bareMetal: {
    title: 'ps1-bare-metal, a course in plain C',
    url: 'https://github.com/spicyjpeg/ps1-bare-metal'
  },
  nugget: {
    title: 'the nugget documentation',
    url: 'https://github.com/pcsx-redux/nugget/blob/main/doc/README.md'
  }
}

const templates = {
  psyqo_sprite: 'PSYQo 2D Sprite',
  book_tour: '1. The machine: tour, under The book',
  psyqo_cube: 'PSYQo Cube',
  madnight_game_object: 'Madnight Game Object',
  psyqo_hello: 'PSYQo Hello World',
  cmake_cube: 'Cube (CMake)',
  nugget_empty: 'Empty (Nugget)'
}

// [template or null for SplashEdit NG, page, why, a second page if there is one]
const noCode = [
  null,
  pages.splashedit,
  'It is a scene editor: you build a scene, script what it does and press Play, with no compiler to set up.'
]

const noCode2d = [
  null,
  pages.sprites,
  'You paint the tile map and lay out the menus in the editor. The sprites, your character among them, are made and moved by a little Lua: there are no blocks for that yet, and no 2D example to start from.'
]

// A walking character is the same starting point from C upwards.
const sprite = (why) => ['psyqo_sprite', pages.textures, why, pages.controllers]

const picks = {
  none: { game2d: noCode2d, game3d: noCode, learn: noCode, port: noCode },
  script: {
    game2d: noCode2d,
    game3d: noCode,
    learn: [
      'book_tour',
      pages.book,
      'The book starts from the hardware. Its programs are C++, which you will pick up as you go.'
    ],
    port: [
      'psyqo_cube',
      pages.psyqo,
      'Your code will have to be rewritten in C++. PSYQo is the shortest way there.'
    ]
  },
  c: {
    game2d: sprite(
      'A character you walk around with the pad over a tiled background. PSYQo is a C++ library, and it takes little C++ to use it.'
    ),
    game3d: [
      'psyqo_cube',
      pages.psyqo,
      'PSYQo is a C++ library, and it takes little C++ to use it.'
    ],
    learn: [
      'cmake_cube',
      pages.bareMetal,
      'Plain C against the hardware, with no library in between.'
    ],
    port: [
      'nugget_empty',
      pages.nugget,
      'An empty project for your own sources, with no framework around them.'
    ]
  },
  cpp: {
    game2d: sprite(
      'A character you walk around with the pad over a tiled background, on a small C++20 library.'
    ),
    game3d: [
      'madnight_game_object',
      pages.madnight,
      'A character in a 3D scene and three kinds of camera, on an engine that has models, animations and menus in place.'
    ],
    learn: [
      'book_tour',
      pages.machine,
      'The book takes the machine one piece per chapter, with a program for each.'
    ],
    port: [
      'psyqo_hello',
      pages.psyqo,
      'The smallest PSYQo program, to move your code into.'
    ]
  },
  console: {
    game2d: sprite(
      'No GTE and no ordering table: textured sprites, a palette each, and the pads.'
    ),
    game3d: [
      'psyqo_cube',
      pages.psyqo,
      'You know the shape of the job; this has the frame loop and a cube in place.'
    ],
    learn: [
      'book_tour',
      pages.machine,
      'Chapter 1 shows what is on the board and what each part costs to reach.'
    ],
    port: [
      'psyqo_hello',
      pages.machine,
      'Read what the machine has before deciding how your code fits it.'
    ]
  }
}

export function pick(know, want) {
  const choice = picks[know]?.[want]
  if (!choice) return undefined
  const [template, page, why, more] = choice
  return {
    template,
    name: template ? templates[template] : 'SplashEdit NG',
    pages: more ? [page, more] : [page],
    why
  }
}

export function render(container, actions) {
  const answers = {}
  const result = document.createElement('div')
  result.setAttribute('aria-live', 'polite')

  function button(text, onClick) {
    const element = document.createElement(actions.buttonTag || 'button')
    element.textContent = text
    element.addEventListener('click', onClick)
    return element
  }

  function update() {
    const choice = pick(answers.know, answers.want)
    result.replaceChildren()
    if (!choice) return
    const heading = document.createElement('h3')
    heading.textContent = 'Start with ' + choice.name
    const why = document.createElement('p')
    why.textContent = choice.why
    result.append(heading, why)
    if (choice.template && actions.onTemplate) {
      result.append(
        button('Show this template', () => actions.onTemplate(choice.template)),
        ' '
      )
    } else if (!choice.template && actions.onSplashEdit) {
      result.append(
        button('Download it from TOOLS', () => actions.onSplashEdit()),
        ' '
      )
    }
    for (const page of choice.pages) {
      result.append(
        button('Read ' + page.title, () => actions.onPage(page.url)),
        ' '
      )
    }
  }

  for (const [key, question] of Object.entries(questions)) {
    const group = document.createElement('fieldset')
    group.style.border = '1px solid var(--vscode-widget-border, #8884)'
    const legend = document.createElement('legend')
    legend.textContent = question.text
    group.append(legend)
    for (const [value, text] of Object.entries(question.answers)) {
      const label = document.createElement('label')
      label.style.display = 'block'
      const radio = document.createElement('input')
      radio.type = 'radio'
      radio.name = 'pick-' + key
      radio.value = value
      radio.addEventListener('change', () => {
        answers[key] = value
        update()
      })
      label.append(radio, ' ' + text)
      group.append(label)
    }
    container.append(group)
  }
  container.append(result)
}
