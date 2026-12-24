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
      game: 'Make a game',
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
  psyqo: {
    title: 'the PSYQo guide',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how'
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
  book_tour: '1. The machine: tour, under The book',
  psyqo_cube: 'PSYQo Cube',
  psyqo_hello: 'PSYQo Hello World',
  cmake_cube: 'Cube (CMake)',
  nugget_empty: 'Empty (Nugget)'
}

// [template or null for SplashEdit NG, page, why]
const noCode = [
  null,
  pages.splashedit,
  'It is a scene editor: you build a scene, script what it does and press Play, with no compiler to set up.'
]

const picks = {
  none: { game: noCode, learn: noCode, port: noCode },
  script: {
    game: noCode,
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
    game: [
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
    game: [
      'psyqo_cube',
      pages.psyqo,
      'A spinning cube to take apart, on a small C++20 library.'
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
    game: [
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
  const [template, page, why] = choice
  return {
    template,
    name: template ? templates[template] : 'SplashEdit NG',
    page,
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
    result.append(
      button('Read ' + choice.page.title, () => actions.onPage(choice.page.url))
    )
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
