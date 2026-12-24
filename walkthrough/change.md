Near the top of `main.cpp`:

```cpp
static constexpr psyqo::Color c_bg =
    {.r = 63, .g = 63, .b = 63};
```

That is the colour behind the cube: red, green and blue, each from 0 to 255. Try `{.r = 0, .g = 64, .b = 128}`.
