// The BUILD tab: what the build commands run in this project, and the variables
// that go with them.

function element(tag, text, properties) {
  const result = document.createElement(tag)
  if (text !== undefined) result.textContent = text
  return Object.assign(result, properties)
}

function button(text, onClick, appearance = 'secondary') {
  const result = element('vscode-button', text, { appearance })
  result.addEventListener('click', onClick)
  return result
}

// Text, fields and buttons side by side.
function row(id, ...content) {
  const result = element('div', undefined, { id })
  result.style.cssText =
    'display: flex; flex-wrap: wrap; align-items: end; gap: 8px; margin: 12px 0'
  result.append(...content)
  return result
}

// Pressing a button leaves the field, which saves it, and the answer would
// replace that button before it is released: no click would come of it. So what
// arrives in between waits.
let pressed = false
let waiting
// The field stays the same one, as somebody may be typing in it, and only gets
// another line when that line has changed.
let field
let given
document.addEventListener('pointerdown', () => {
  pressed = true
})
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    pressed = false
    window.setTimeout(() => {
      const update = waiting
      waiting = undefined
      update?.()
    })
  })
}

export function render(container, state, post) {
  if (pressed) {
    waiting = () => render(container, state, post)
    return
  }
  waiting = undefined
  const focused = field !== undefined && document.activeElement === field
  const { selectionStart, selectionEnd } = (focused && field.control) || {}
  container.replaceChildren()
  const view = element('div')
  container.append(view)
  if (state.project === undefined) {
    view.append(element('p', 'Open a project to build it.'))
    return
  }

  if (!field) {
    field = element('vscode-text-field', 'Build variables', {
      id: 'build-variables',
      placeholder: 'NAME=value OTHER=value',
      size: 60
    })
    field.addEventListener('change', () =>
      post({ command: 'setBuildVariables', variables: field.value })
    )
  }
  if (given !== state.variables) field.value = given = state.variables
  const save = (variables) => {
    field.value = variables
    post({ command: 'setBuildVariables', variables })
  }

  view.append(element('h2', 'Build ' + state.project))
  for (const { name } of state.commands) {
    // The line goes along, so that what is typed is what gets built.
    const run = () =>
      post({ command: 'build', name, variables: field.value })
    view.append(button(name, run, 'primary'), ' ')
  }

  const list = element('ul', undefined, { id: 'build-commands' })
  for (const { name, own, command } of state.commands) {
    const item = element('li', name)
    if (command) {
      item.append(' runs ', element('code', command))
      if (own) item.append(", from the project's tasks.json")
    } else {
      item.append(" runs the project's own task, which takes no variables from here")
    }
    list.append(item)
  }
  view.append(list)

  if (state.commands.some(({ own }) => !own)) {
    const where = element('span')
    if (state.folder === undefined) {
      where.append('The first build asks which folder to run make in.')
    } else {
      where.append(
        'make runs in ',
        state.folder === '.'
          ? "the project's own folder"
          : element('code', state.folder),
        '.'
      )
    }
    const choose = button('Choose the folder', () =>
      post({ command: 'chooseMakeFolder' })
    )
    const folder = row('build-folder', where, choose)
    folder.style.alignItems = 'center'
    view.append(folder)
  }

  if (!state.commands.some(({ own, takesVariables }) => !own || takesVariables)) {
    // Left from before the project had these tasks: they won't run with it.
    if (!state.variables) return
  }
  view.append(
    element('hr'),
    element(
      'p',
      "The line below goes on make's command line, for these three buttons and the commands of the same name, until you change it. It stays with this project on your computer, and isn't written in its files."
    ),
    row(
      'build-line',
      field,
      ...(state.variables ? [button('Empty it', () => save(''))] : [])
    )
  )
  const sets = Object.entries(state.sets)
  if (sets.length > 0) {
    view.append(element('p', 'From this project, to put on that line:'))
    for (const [name, variables] of sets) {
      const set = row(
        'build-set-' + name,
        button(name, () => save(variables)),
        element('code', variables)
      )
      set.style.alignItems = 'center'
      view.append(set)
    }
  }
  if (state.commands.some(({ own }) => own)) {
    view.append(
      element(
        'p',
        'Run Build Task (Ctrl+Shift+B) runs tasks.json as it is written, without these variables.'
      )
    )
  }
  if (focused) {
    field.focus()
    field.control.setSelectionRange(selectionStart, selectionEnd)
  }
}
