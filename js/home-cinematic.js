// Scroll story: 8 stills, 7 clips. Clip n moves from scene n to scene n+1.
(() => {
  const root = document.getElementById("cine");
  if (!root) return;

  const scenes = [...root.querySelectorAll(".scene")];
  const images = scenes.map(scene => scene.querySelector("img"));

  function loadImage(index) {
    const image = images[index];
    if (!image || !image.dataset.src) return;
    image.loading = "eager";
    image.src = image.dataset.src;
    delete image.dataset.src;
  }

  function loadStaticImages() {
    if (!("IntersectionObserver" in window)) {
      images.forEach((image, index) => loadImage(index));
      return;
    }

    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        loadImage(images.indexOf(entry.target));
        observer.unobserve(entry.target);
      });
    }, { rootMargin: "200px 0px" });
    images.forEach(image => observer.observe(image));
  }

  if (!window.gsap || !window.ScrollTrigger || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    loadStaticImages();
    return;
  }

  gsap.registerPlugin(ScrollTrigger);
  root.classList.add("is-scrub");

  const copies = scenes.map(scene => scene.querySelector(".copy"));
  const bar = root.querySelector(".cine-bar");
  const connection = navigator.connection;
  const lite = matchMedia("(max-width: 720px)").matches
    || connection?.saveData
    || /^(slow-2g|2g)$/.test(connection?.effectiveType || "");
  const clamp = gsap.utils.clamp(0, 1);
  const state = { p: 0 };
  const players = [...root.querySelectorAll("video")];
  const seekInterval = 1000 / 30;
  let direction = 1;
  let pendingSeek = null;
  let seekFrame = 0;
  let lastSeekAt = 0;

  function setStyle(element, property, value) {
    const next = String(value);
    if (element && element.style[property] !== next) element.style[property] = next;
  }

  function loadClip(n, active) {
    if (lite || n < 0 || n > 6) return null;

    const video = players[n % players.length];
    if (!video) return null;

    const clip = String(n);
    const preload = active ? "auto" : "metadata";
    if (video.dataset.clip !== clip) {
      if (pendingSeek?.video === video) pendingSeek = null;
      video.pause();
      video.dataset.clip = clip;
      delete video.dataset.failed;
      delete video.dataset.ready;
      delete video.dataset.buffering;
      setStyle(video, "opacity", 0);
      video.preload = preload;
      video.src = `assets/cinematic/clip-${String(n + 1).padStart(2, "0")}.mp4`;
      video.load();
    } else if (video.preload !== preload) {
      video.preload = preload;
    }

    return video;
  }

  function flushSeek() {
    seekFrame = 0;
    const request = pendingSeek;
    if (!request) return;

    const { video, clip, time } = request;
    if (video.dataset.clip !== clip || video.dataset.failed) {
      pendingSeek = null;
      return;
    }
    if (video.seeking) return;

    const now = performance.now();
    if (now - lastSeekAt < seekInterval) {
      seekFrame = requestAnimationFrame(flushSeek);
      return;
    }

    pendingSeek = null;
    if (video.readyState < 2 || Math.abs(video.currentTime - time) < 0.04) return;

    lastSeekAt = now;
    video.currentTime = time;
  }

  function scheduleSeek(video, time) {
    if (!video || video.dataset.failed) return;
    if (!video.seeking && Math.abs(video.currentTime - time) < 0.04) return;

    pendingSeek = { video, clip: video.dataset.clip, time };
    if (!video.seeking && !seekFrame) seekFrame = requestAnimationFrame(flushSeek);
  }

  function render() {
    const pos = clamp(state.p) * 7;
    const i = Math.min(6, Math.floor(pos));
    const local = pos - i;
    const t = clamp((local - 0.15) / 0.7);

    loadImage(i);
    loadImage(i + 1);
    loadImage(direction > 0 ? i + 2 : i - 1);
    const video = loadClip(i, true);
    let neighbor = direction > 0 ? i + 1 : i - 1;
    if (neighbor < 0 || neighbor > 6) neighbor = i === 0 ? 1 : 5;
    loadClip(neighbor, false);

    const ready = video
      && !video.dataset.failed
      && video.dataset.ready === "1"
      && Number.isFinite(video.duration)
      && video.duration > 0;

    players.forEach(player => setStyle(player, "opacity",
      player === video && ready && t > 0 && t < 1 ? 1 : 0));
    if (ready) scheduleSeek(video, t * Math.max(0, video.duration - 0.05));

    images.forEach((image, n) => {
      let opacity = 0;
      if (n === i) opacity = ready && t >= 1 ? 0 : 1;
      if (n === i + 1) opacity = ready ? (t >= 1 ? 1 : 0) : t;
      setStyle(image, "opacity", opacity);
    });

    copies.forEach((copy, n) => {
      const opacity = clamp(1.6 - Math.abs(pos - n) * 3.2);
      setStyle(copy, "opacity", opacity);
      setStyle(copy, "visibility", opacity ? "visible" : "hidden");
      if (opacity) setStyle(copy, "transform", `translateY(${(n - pos) * 60}px)`);
    });
    setStyle(bar, "transform", `scaleX(${state.p})`);
  }

  players.forEach(video => {
    video.preload = "metadata";
    video.addEventListener("loadeddata", () => {
      const expectedSource = `clip-${String(Number(video.dataset.clip) + 1).padStart(2, "0")}.mp4`;
      if (video.currentSrc.includes(expectedSource)) {
        delete video.dataset.buffering;
        video.dataset.ready = "1";
        render();
      }
    });
    video.addEventListener("waiting", () => { video.dataset.buffering = "1"; });
    video.addEventListener("stalled", () => { video.dataset.buffering = "1"; });
    video.addEventListener("canplay", () => {
      delete video.dataset.buffering;
      if (pendingSeek?.video === video && !video.seeking && !seekFrame) {
        seekFrame = requestAnimationFrame(flushSeek);
      }
    });
    video.addEventListener("seeked", () => {
      delete video.dataset.buffering;
      if (pendingSeek?.video === video && !seekFrame) {
        seekFrame = requestAnimationFrame(flushSeek);
      }
    });
    video.addEventListener("error", event => {
      video.dataset.failed = "1";
      delete video.dataset.ready;
      if (pendingSeek?.video === video) pendingSeek = null;
      console.error("Could not load cinematic transition video:", video.currentSrc, event);
      render();
    });
  });

  gsap.to(state, {
    p: 1,
    ease: "none",
    onUpdate: render,
    scrollTrigger: {
      trigger: root,
      start: "top 72px",
      end: "bottom bottom",
      scrub: 0.15,
      invalidateOnRefresh: true,
      onUpdate: trigger => {
        if (trigger.direction) direction = trigger.direction;
      }
    }
  });
  render();
})();
