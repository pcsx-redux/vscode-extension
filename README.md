# PSX.Dev VSCode extension

Write programs for the PlayStation 1. The extension installs the compiler and the emulator, creates a project that builds, and runs it under the debugger.

![A turning cube in PCSX-Redux beside the code that draws it](images/cube.png)

## Your first cube

1. Press **Ctrl+Shift+P** and run `PSX.Dev: Show panel`.
2. In the panel, open **TEMPLATES**, then **PSYQo SDK**. Under **PSYQo Cube**, press **Install recommended tools**.
3. Type a name at the top of the page and press **Create** under **PSYQo Cube**. VS Code reopens on the new project.
4. Run `PSX.Dev: Build Debug`, then `PSX.Dev: Launch PCSX-Redux`, then press **F5**. The debugger stops before your program starts: press **F5** again. A cube turns on a grey screen.
5. In `main.cpp`, find `c_bg`, change its numbers and save. Stop the debugger, build, and press **F5** twice again. The background has your colour.

The same steps are in VS Code's walkthrough: run `Welcome: Open Walkthrough` and pick **Your first PlayStation program**.

## Where to go next

- [Learning the PlayStation](https://learn.consoledev.net), the book, for anyone new to the console. Its examples are templates, under **The book**.
- [SplashEdit NG](https://github.com/psxsplash/splashedit-ng), for making a game with little or no programming. The TOOLS tab downloads its nightly build.
- [Hardware reference](https://psx-spx.consoledev.net/dev/), for what each register does.
- [Madnight Engine](https://forceh91.github.io/psyqo-madnight-engine/), a C++ engine for 3D games. Its examples are templates, under **Madnight Engine**.
- [PSYQo guide](https://github.com/pcsx-redux/nugget/tree/main/psyqo#how), for the C++ library the PSYQo templates use.
- [tools.psx.dev](https://tools.psx.dev), tools that run in your browser.
- [PSX.Dev](https://psx.dev/) and the [Discord server](https://discord.gg/QByKPpH).

## Building other projects

The BUILD tab of the panel builds the project you have open, also one that the extension didn't create. `Build Debug`, `Build Release` and `Clean` run the project's own tasks of these names if it has them, and `make` if it doesn't. If the Makefile isn't in the project's own folder, the first build asks where it is.

Many projects have make variables of their own. Write them on the tab's line, as you would after `make`:

```
BOOT=cart PACK_SHELL=true
```

The line is added to make's command line until you change it, and the tab shows the commands that will run. A `BUILD=` on it replaces the one of the button. A project can offer sets of variables to choose from, in its `.vscode/settings.json`:

```json
{
  "psxDev.makeFolder": "openbios",
  "psxDev.buildVariableSets": {
    "Cart": "BOOT=cart PACK_SHELL=true",
    "Fast boot": "BOOT_MODE=fast"
  }
}
```

Two limits:

- The variables are for make. xmake keeps its own: `xmake f --name=value`, once in a terminal, holds until you build for another mode. CMake projects have their presets.
- If the project has a `tasks.json`, **Run Build Task** (Ctrl+Shift+B) runs it as it is written, without your variables.

## In the chat

In VS Code 1.95 or newer, an agent in the chat can use the extension too. It can list the templates, create a project, build it and get the compiler's errors back with their file and line, start the program in PCSX-Redux and read what it prints. While the program runs, it can take a screenshot, look at video memory, registers and variables, pause, and save and load states. It can also search the [hardware reference](https://psx-spx.consoledev.net/dev/), and gets the section with its link. Ask it, or type `#psxdev` in the chat to name a tool yourself.

Creating a project, building, starting PCSX-Redux and saving a state ask you first, and show what will run. The PCSX-Redux that the tools start has its web server on, on a port of its own, and like its GDB server that is open to your local network. The tools don't install anything: what is missing is installed from the TOOLS tab. In editors without this part of VS Code's API, the extension works as before.

## Installing

Besides the Visual Studio Marketplace, the extension is published on [Open VSX](https://open-vsx.org/extension/grumpycoders/psx-dev) for VSCodium, Cursor and other editors based on VS Code, and each release's `.vsix` is attached to the [GitHub releases](https://github.com/pcsx-redux/vscode-extension/releases), to install with **Extensions: Install from VSIX...**.

The TOOLS tab installs the tools on the most common systems. Where that does not work, use each tool's homepage, or the [installation instructions](https://github.com/pcsx-redux/nugget/blob/main/psyqo/GETTING_STARTED.md). On a Linux distribution the panel does not know, it can use [Linuxbrew](https://docs.brew.sh/Homebrew-on-Linux).

## Known issues and limitations

- Windows, Ubuntu, Arch Linux and macOS are the targets. Other systems may work, with more done by hand.
- Only Windows and Ubuntu have been used much.
- The extension does not work in a browser, as it runs external tools. A remote SSH session may work but has not been tested.
- On Linux, PCSX-Redux is an AppImage and needs FUSE (the `fusermount` program).
- A project's folder can't have a space anywhere in its path. If your user name has one, pick another folder when creating a project, such as `C:\psx`.
- The ARM64 build of VS Code on Windows has no PCSX-Redux or SplashEdit NG build yet.
- `PSX.Dev: Launch PCSX-Redux` downloads its own PCSX-Redux the first time. To start yours instead, put its full path in the `psxDev.reduxPath` setting.
- SplashEdit NG has builds for Windows and Linux on x86-64 (glibc 2.38 or newer), and for macOS on Apple silicon.

The [changelog](CHANGELOG.md) lists what each version changed.
