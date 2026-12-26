{{=<% %>=}}// A small 2D game to start from: a character that you walk around with the
// directional pad, over a background made of tiles.
//
// The book's chapters on the two things this uses:
//   https://learn.consoledev.net/textures/     texture pages and palettes
//   https://learn.consoledev.net/controllers/  reading the pads

#include <stdint.h>

#include "psyqo/application.hh"
#include "psyqo/fragments.hh"
#include "psyqo/gpu.hh"
#include "psyqo/primitives/common.hh"
#include "psyqo/primitives/misc.hh"
#include "psyqo/primitives/sprites.hh"
#include "psyqo/scene.hh"
#include "psyqo/simplepad.hh"

namespace {

// The pictures. Each is 16x16 pixels, and each character picks one of the 16
// colors of a palette: '.' is color 0, '1' is color 1, and so on. Draw your own.
constexpr const char* c_pictures[4][16] = {
    // 0: grass
    {"1111111111111111", "1111111111111111", "1112111111111111", "1121211111111111",
     "1111111111111111", "1111111111111111", "1111111111211111", "1111111112121111",
     "1111111111111111", "1111111111111111", "1111111111111111", "1111121111111111",
     "1111212111111111", "1111111111111211", "1111111111112121", "1111111111111111"},
    // 1: rock
    {"1111111111111111", "1111111111111111", "1111113333111111", "1111334444311111",
     "1113444444431111", "1134445444443111", "1134454444443111", "1344444444444311",
     "1344444444454311", "1344444444544311", "1334444444444331", "1133444444443311",
     "1113333333333111", "1111333333331111", "1111111111111111", "1111111111111111"},
    // 2: the character, standing
    {".....111111.....", "....12222221....", "...1222222221...", "...1333333331...",
     "...1343333431...", "...1333333331...", "....13333331....", "....15555551....",
     "...1555555551...", "..135555555531..", "..135555555531..", "...1555555551...",
     "....16666661....", "....16611661....", "....1661.1661...", "....111..111...."},
    // 3: the character, mid step
    {"................", ".....111111.....", "....12222221....", "...1222222221...",
     "...1333333331...", "...1343333431...", "...1333333331...", "....13333331....",
     "...1555555551...", "..155555555551..", "..135555555531..", "...1555555551...",
     "....16666661....", "...1661111661...", "..1661....1661..", "..111......111.."},
};

// The palettes (CLUTs), one for the background and one for the character. A color
// is 15 bits, five each of blue, green and red: 0bSBBBBBGGGGGRRRRR. A color of
// exactly 0x0000 is not drawn, which is how the character has no box around it.
alignas(4) constexpr uint16_t c_groundPalette[16] = {0x0000, 0x1a25, 0x2308, 0x294a, 0x4a52, 0x6318};
alignas(4) constexpr uint16_t c_heroPalette[16] = {0x0000, 0x0842, 0x109c, 0x3adf, 0x0421, 0x7d29, 0x28c6};

// The map, one character per tile of 16x16 pixels: '#' is a rock, which you
// cannot walk through. 20 by 15 tiles cover a 320x240 screen.
constexpr const char* c_map[15] = {
    "####################",  //
    "#..................#",  //
    "#..................#",  //
    "#....##............#",  //
    "#....##......#.....#",  //
    "#............#.....#",  //
    "#............#.....#",  //
    "#..................#",  //
    "#..................#",  //
    "#...#.........##...#",  //
    "#...#..............#",  //
    "#...###............#",  //
    "#..................#",  //
    "#..................#",  //
    "####################",  //
};
constexpr unsigned c_mapWidth = 20;
constexpr unsigned c_mapHeight = 15;

// The GPU wants 4 bits per pixel, four pixels to a 16-bit word, with the first
// pixel in the lowest bits. The compiler does the conversion from the text above.
// The four pictures sit side by side: 64 pixels, which is 16 words per line.
struct Texture {
    alignas(4) uint16_t words[16 * 16];
};
constexpr Texture makeTexture() {
    Texture texture = {};
    for (unsigned picture = 0; picture < 4; picture++) {
        for (unsigned y = 0; y < 16; y++) {
            for (unsigned x = 0; x < 16; x++) {
                char c = c_pictures[picture][y][x];
                uint16_t color = c == '.' ? 0 : c - '0';
                texture.words[y * 16 + picture * 4 + x / 4] |= color << ((x % 4) * 4);
            }
        }
    }
    return texture;
}
constexpr Texture c_texture = makeTexture();

// Where things go in video memory. The two screen buffers are on the left, so
// the texture goes to the right of them, with the palettes below its page.
constexpr int16_t c_textureX = 768;
constexpr int16_t c_textureY = 0;
constexpr int16_t c_paletteX = 768;
constexpr int16_t c_groundPaletteY = 256;
constexpr int16_t c_heroPaletteY = 257;

class Game final : public psyqo::Application {
    void prepare() override;
    void createScene() override;

  public:
    psyqo::SimplePad m_pad;
};

class GameScene final : public psyqo::Scene {
    void start(Scene::StartReason reason) override;
    void frame() override;
    void move(int dx, int dy);

    // Everything is drawn twice over: while the GPU draws one frame, the next one
    // is being written in the other set.
    psyqo::Fragments::SimpleFragment<psyqo::Prim::TPage> m_page[2];
    psyqo::Fragments::SimpleFragment<psyqo::Prim::Sprite16x16> m_tiles[2][c_mapWidth * c_mapHeight];
    psyqo::Fragments::SimpleFragment<psyqo::Prim::Sprite16x16> m_hero[2];

    // The character's top left corner, in pixels.
    int16_t m_x = 152;
    int16_t m_y = 112;
    unsigned m_steps = 0;
};

Game game;
GameScene gameScene;

// Is there a rock at this pixel?
bool solid(int x, int y) { return c_map[y / 16][x / 16] == '#'; }

}  // namespace

void Game::prepare() {
    psyqo::GPU::Configuration config;
    config.set(psyqo::GPU::Resolution::W320)
        .set(psyqo::GPU::VideoMode::AUTO)
        .set(psyqo::GPU::ColorMode::C15BITS)
        .set(psyqo::GPU::Interlace::PROGRESSIVE);
    gpu().initialize(config);
}

void Game::createScene() {
    m_pad.initialize();
    pushScene(&gameScene);
}

void GameScene::start(Scene::StartReason reason) {
    // Copy the pictures and the palettes to video memory, once.
    gpu().uploadToVRAM(c_texture.words, {.pos = {{.x = c_textureX, .y = c_textureY}}, .size = {{.w = 16, .h = 16}}});
    gpu().uploadToVRAM(c_groundPalette, {.pos = {{.x = c_paletteX, .y = c_groundPaletteY}}, .size = {{.w = 16, .h = 1}}});
    gpu().uploadToVRAM(c_heroPalette, {.pos = {{.x = c_paletteX, .y = c_heroPaletteY}}, .size = {{.w = 16, .h = 1}}});
}

// Moves the character, unless one of its four corners would end up in a rock.
// The box that collides is a little narrower than the picture.
void GameScene::move(int dx, int dy) {
    int left = m_x + dx + 3;
    int right = m_x + dx + 12;
    int top = m_y + dy + 8;
    int bottom = m_y + dy + 15;
    if (solid(left, top) || solid(right, top) || solid(left, bottom) || solid(right, bottom)) return;
    m_x += dx;
    m_y += dy;
}

void GameScene::frame() {
    const int parity = gpu().getParity();

    // Read the pad, and walk.
    int dx = 0;
    int dy = 0;
    if (game.m_pad.isButtonPressed(psyqo::SimplePad::Pad1, psyqo::SimplePad::Left)) dx -= 1;
    if (game.m_pad.isButtonPressed(psyqo::SimplePad::Pad1, psyqo::SimplePad::Right)) dx += 1;
    if (game.m_pad.isButtonPressed(psyqo::SimplePad::Pad1, psyqo::SimplePad::Up)) dy -= 1;
    if (game.m_pad.isButtonPressed(psyqo::SimplePad::Pad1, psyqo::SimplePad::Down)) dy += 1;
    if (dx) move(dx, 0);
    if (dy) move(0, dy);
    if (dx || dy) m_steps++;

    // The texture page says where the pictures are, and how many bits a pixel
    // has, for every sprite that follows.
    auto& page = m_page[parity];
    page.primitive.attr.setPageX(c_textureX / 64)
        .setPageY(c_textureY / 256)
        .set(psyqo::Prim::TPageAttr::Tex4Bits)
        .enableDisplayArea();
    gpu().chain(page);

    // The background covers the whole screen, so there is nothing to clear.
    const psyqo::PrimPieces::ClutIndex ground = psyqo::Vertex{{.x = c_paletteX, .y = c_groundPaletteY}};
    for (unsigned row = 0; row < c_mapHeight; row++) {
        for (unsigned column = 0; column < c_mapWidth; column++) {
            auto& tile = m_tiles[parity][row * c_mapWidth + column];
            tile.primitive.position = {{.x = int16_t(column * 16), .y = int16_t(row * 16)}};
            // Picture 0 is at U = 0, picture 1 at U = 16.
            uint8_t u = c_map[row][column] == '#' ? 16 : 0;
            tile.primitive.texInfo = {.u = u, .v = 0, .clut = ground};
            gpu().chain(tile);
        }
    }

    // The character is drawn last, so it is on top. Every 8 steps it changes
    // between the two pictures of the walk.
    const psyqo::PrimPieces::ClutIndex colors = psyqo::Vertex{{.x = c_paletteX, .y = c_heroPaletteY}};
    auto& hero = m_hero[parity];
    hero.primitive.position = {{.x = m_x, .y = m_y}};
    uint8_t u = (m_steps / 8) % 2 ? 48 : 32;
    hero.primitive.texInfo = {.u = u, .v = 0, .clut = colors};
    gpu().chain(hero);
}

int main() { return game.run(); }
