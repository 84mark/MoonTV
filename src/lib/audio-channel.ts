import type Artplayer from 'artplayer';

const labels = {
  original: '原声',
  left: '左声道（双耳）',
  right: '右声道（双耳）',
};
type Channel = keyof typeof labels;

/** One graph per video. Keep the original signal intact until a side is selected. */
function connectVideo(context: AudioContext, video: HTMLVideoElement) {
  // Upmix true mono to two equal channels before selecting either side.
  const stereo = context.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  stereo.channelInterpretation = 'speakers';
  const split = context.createChannelSplitter(2);
  const pair = context.createChannelMerger(2);
  stereo.connect(split);
  pair.connect(context.destination);

  // A media element can only be bound once, even after closing its context.
  const source = context.createMediaElementSource(video);
  return (channel: Channel) => {
    source.disconnect();
    split.disconnect();
    if (channel === 'original') {
      source.connect(context.destination);
      return;
    }

    const side = channel === 'left' ? 0 : 1;
    split.connect(pair, side, 0);
    split.connect(pair, side, 1);
    source.connect(stereo);
  };
}

async function ensureRunning(context: AudioContext) {
  if (context.state === 'running') return;
  // Some autoplay policies leave resume() pending indefinitely.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(reject, 2000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

/** Artplayer mutates its menu entries. Each player needs its own options and state. */
export function audioChannelSetting(): Artplayer['Setting'] {
  let current: Channel = 'original';
  let context: AudioContext | undefined;
  let route: ReturnType<typeof connectVideo> | undefined;
  let request = 0;
  let listening = false;

  function close() {
    if (context) void context.close().catch(() => undefined);
    context = undefined;
    route = undefined;
  }

  return {
    name: 'audio-channel',
    html: '声道',
    tooltip: labels.original,
    selector: (Object.keys(labels) as Channel[]).map((channel) => ({
      channel,
      html: labels[channel],
      default: channel === current,
    })),
    async onSelect(item) {
      const selected: Channel = item.channel;
      const id = ++request;
      if (selected === 'original' && !route) {
        close();
        return labels.original;
      }

      const video = this.video;
      const url = video.currentSrc || video.src;
      const nativeHls = video.dataset.nativeHls === 'true';
      try {
        const unsafeSource =
          !video.srcObject &&
          (!url ||
            (!video.crossOrigin &&
              new URL(url, document.baseURI).origin !== location.origin));
        if (!route && (nativeHls || unsafeSource || !window.AudioContext)) {
          throw new Error('unsupported');
        }
        if (!context) context = new AudioContext();
        if (!listening) {
          listening = true;
          this.on('destroy', () => {
            ++request;
            close();
          });
          this.on('video:play', () => {
            if (context && context.state !== 'running') {
              void context.resume().catch(() => undefined);
            }
          });
        }
        await ensureRunning(context);
        if (id !== request || this.isDestroy) return labels[current];
        if (!route) route = connectVideo(context, video);
        route(selected);
        current = selected;
        this.notice.show = labels[current];
      } catch {
        if (id !== request || this.isDestroy) return labels[current];
        if (!route) {
          close();
        } else {
          try {
            route(current);
          } catch {
            route('original');
            current = 'original';
          }
        }
        // Artplayer 5 checks the clicked row before awaiting onSelect.
        const previous = item.$option.find(
          (entry) => entry.channel === current
        );
        const menu = this.setting as Artplayer['setting'] & {
          check(option: Artplayer['Setting']): void;
        };
        if (previous) menu.check(previous);
        this.notice.show = nativeHls
          ? '浏览器原生 HLS 暂不支持声道切换，已保留原声'
          : '当前浏览器或片源无法切换声道，已保留' + labels[current];
      }
      return labels[current];
    },
  };
}
