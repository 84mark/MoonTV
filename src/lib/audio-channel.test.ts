import type Artplayer from 'artplayer';

import { audioChannelSetting } from './audio-channel';

const originalContext = window.AudioContext;
afterEach(() => {
  if (originalContext) window.AudioContext = originalContext;
  else Reflect.deleteProperty(window, 'AudioContext');
  jest.useRealTimers();
});

function node() {
  // Keep only active connections so stale routes and duplicate outputs fail.
  const connect = jest.fn();
  return { connect, disconnect: () => connect.mockClear() };
}

function setup() {
  const source = node();
  const stereo = node();
  const split = node();
  const pair = node();
  const context = {
    state: 'running',
    destination: {},
    createMediaElementSource: jest.fn(() => source),
    createGain: () => stereo,
    createChannelSplitter: () => split,
    createChannelMerger: () => pair,
    resume: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
  };
  const create = jest.fn(() => context);
  Object.assign(window, { AudioContext: create });

  const video = document.createElement('video');
  video.src = '/movie.mp4';
  const events: Record<string, () => void> = {};
  const check = jest.fn();
  const player = {
    video,
    notice: { show: '' },
    setting: { check },
    on(name: string, handler: () => void) {
      events[name] = handler;
    },
  };
  const { selector, onSelect } = audioChannelSetting();
  if (!selector || !onSelect) throw new Error('Missing channel selector');
  const select = (channel: string) =>
    onSelect.call(
      player as unknown as Artplayer,
      {
        ...selector.find((entry) => entry.channel === channel),
        $option: selector,
      } as Artplayer['SettingOption'],
      document.createElement('div'),
      new Event('click')
    );
  return {
    select,
    video,
    events,
    check,
    create,
    context,
    source,
    stereo,
    split,
    pair,
  };
}

it('leaves original playback untouched until a side is chosen', async () => {
  const { select, create } = setup();
  expect(await select('original')).toBe('原声');
  expect(create).not.toHaveBeenCalled();
});

it('duplicates either side to both ears and restores the original signal', async () => {
  const {
    select,
    video,
    create,
    context,
    source,
    stereo,
    split,
    pair,
    events,
  } = setup();
  expect(await select('left')).toBe('左声道（双耳）');
  expect(stereo).toMatchObject({
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });
  expect(source.connect.mock.calls).toEqual([[stereo]]);
  expect(stereo.connect.mock.calls).toEqual([[split]]);
  expect(split.connect.mock.calls).toEqual([
    [pair, 0, 0],
    [pair, 0, 1],
  ]);
  expect(pair.connect.mock.calls).toEqual([[context.destination]]);

  video.src = '/next.mp4';
  await select('right');
  expect(await select('right')).toBe('右声道（双耳）');
  expect(split.connect.mock.calls).toEqual([
    [pair, 1, 0],
    [pair, 1, 1],
  ]);
  expect(await select('original')).toBe('原声');
  expect(split.connect).not.toHaveBeenCalled();
  expect(source.connect.mock.calls).toEqual([[context.destination]]);
  expect(create).toHaveBeenCalledTimes(1);
  expect(context.createMediaElementSource).toHaveBeenCalledTimes(1);
  expect(context.createMediaElementSource).toHaveBeenCalledWith(video);
  expect(context.close).not.toHaveBeenCalled();
  events.destroy();
  expect(context.close).toHaveBeenCalledTimes(1);
});

it.each(['native HLS', 'cross-origin', 'no Web Audio'])(
  'preserves original playback for %s',
  async (condition) => {
    const { select, video, create, check } = setup();
    if (condition === 'native HLS') video.dataset.nativeHls = 'true';
    if (condition === 'cross-origin')
      video.src = 'https://cdn.example/video.mp4';
    if (condition === 'no Web Audio')
      Reflect.deleteProperty(window, 'AudioContext');
    expect(await select('left')).toBe('原声');
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'original' })
    );
    expect(create).not.toHaveBeenCalled();
  }
);

it('restores both the route and menu if a switch fails', async () => {
  const { select, split, pair, check } = setup();
  await select('left');
  split.connect.mockImplementationOnce(() => {
    throw new Error('Cannot connect');
  });
  expect(await select('right')).toBe('左声道（双耳）');
  expect(split.connect.mock.calls).toEqual([
    [pair, 0, 0],
    [pair, 0, 1],
  ]);
  expect(check).toHaveBeenCalledWith(
    expect.objectContaining({ channel: 'left' })
  );
});

it('times out before taking over the video if autoplay blocks audio', async () => {
  jest.useFakeTimers();
  const { select, context } = setup();
  context.state = 'suspended';
  context.resume.mockReturnValue(new Promise<undefined>(() => undefined));
  const pending = select('left');
  jest.advanceTimersByTime(2000);
  expect(await pending).toBe('原声');
  expect(context.createMediaElementSource).not.toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledTimes(1);
});

it('ignores a selection that completes after destruction', async () => {
  const { select, events, context } = setup();
  const pending = select('left');
  events.destroy();
  await pending;
  expect(context.createMediaElementSource).not.toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledTimes(1);
});
