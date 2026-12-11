# UniTrack demo video

Records a walkthrough of the student and teacher web apps with synthetic data. Nothing here touches `backend/unitrack.db`.

## Run

```powershell
backend\venv\Scripts\python.exe -m pip install -r demo\requirements-demo.txt
backend\venv\Scripts\python.exe -m playwright install chromium
backend\venv\Scripts\python.exe demo\run_demo.py
```

The script:

1. Seeds `demo/demo.db` with two students (Alice Doe, Bob Doe, group 933/1), a teacher (Ana Example), and classes timed around the current time.
2. Starts the API on port 8000 and Vite on port 5173, then stops both when it finishes.
3. Signs in by minting session tokens for the seeded users. Microsoft sign-in is bypassed for the demo.
4. Records each scene in two browser contexts (student and teacher) and joins the clips into `demo/out/unitrack-demo.mp4`.

Run it close to when you seed the data, since the classes are relative to the time of the seed.

## Files

- `seed_demo.py`: builds the demo database.
- `run_demo.py`: servers, recording scenes, stitching.
- `requirements-demo.txt`: `playwright` and `imageio-ffmpeg`.
- `demo.db` and `out/` are gitignored.
