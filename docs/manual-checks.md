# Manual checks
Checks that need a person, judged on the images `make screenshots` writes, plus
anything a device must show. The run itself fails on error banners, spinners,
unloaded art, wrong image sizes and the checks its specs name.

------------------------------------------------------------------------
## Web client
- Now Playing shows the title whole where there is room, large album art, and
  the time readouts and transport controls whole and full height;
  `screenshots/web/04-now-playing.png`.
- The player's frame is sharp, not a blurred low-quality start;
  `screenshots/web/03-player.png`.
- No system alert, keyboard, focus ring or debug overlay in any shot;
  `screenshots/web/`.

------------------------------------------------------------------------
## Admin pages
- The Riveras' devices on Households read as a family's devices, not test
  tooling; `screenshots/server/05-households.png`.
- No system alert, focus ring or debug overlay in any shot;
  `screenshots/server/`.

------------------------------------------------------------------------
## Demo server
- The demo runs local-only metadata: no shot shows TMDB art, such as cast
  headshots; every shot in `screenshots/`.
- No title shows a URL that came from a file's title tag;
  `screenshots/web/04-now-playing.png`.
- A changed folder `cover.jpg` shows only once its songs are touched and Music
  is rescanned: after replacing one, touch the songs and run Scan Music.
- Every movie station plays continuously, never between programs;
  `screenshots/web/06-stations.png`.
- Other clients play Sprite Fright as Maya and move her position, which every
  shot of it needs at 2:48: run `make screenshots` while no one else plays it
  as Maya.
- The app store review accounts and their households live on the demo: no
  shot shows them, and nothing changes them; `screenshots/server/`.


------------------------------------------------------------------------
*End of Manual checks*
