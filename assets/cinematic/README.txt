Put your files here with these exact names:
scene-01.png ... scene-08.png   (the current stills are 1344x756)
clip-01.mp4  ... clip-07.mp4    (clip-01 goes from scene-01 to scene-02, and so on)
scene-08.png is currently the final frame of clip-07, used as its still fallback.

Scroll scrubbing needs frequent closed-GOP keyframes for fast seeks in either
direction. The original clips had one sync frame each, so most seeks decoded
from the start of the 4-second clip. The current clips are H.264 at 1280x720
and 24 fps, with 16 closed keyframes spaced 0.25 seconds apart. AAC audio is
copied through. Their video SSIM against the originals is 0.984-0.987.

To reproduce the current encoding:
ffmpeg -i input.mp4 -map 0:v:0 -map 0:a? -vf "fps=24,scale=1280:-2" -c:v libx264 -preset medium -crf 22 -g 6 -keyint_min 6 -sc_threshold 0 -bf 0 -force_key_frames "expr:gte(t,n_forced*0.25)" -forced-idr 1 -x264-params "open-gop=0" -pix_fmt yuv420p -c:a copy -movflags +faststart clip-01.mp4

The homepage loads the current clip with preload=auto and one adjacent clip
with preload=metadata. On narrow screens and data-saving connections it uses
the still-image transitions without loading video.
