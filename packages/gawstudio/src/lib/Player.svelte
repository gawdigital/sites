<script lang="ts">
  // A service's sound sample, before and after: a play button and a switch between the two versions, which play in
  // step (`scripts/player.js`). Without JavaScript the browser's own players stand in for it, one for each version.
  import { script } from '@gaw/ui/scripts.ts';

  import pause from './art/pause.svg?raw';
  import play from './art/play.svg?raw';
  import masteringAfter from './audio/mastering-after.mp3';
  import masteringBefore from './audio/mastering-before.mp3';
  import mixAfter from './audio/mix-after.mp3';
  import mixBefore from './audio/mix-before.mp3';
  import recordingAfter from './audio/recording-after.mp3';
  import recordingBefore from './audio/recording-before.mp3';
  import PLAYER from './scripts/player.js?raw';
  import type { Service } from './site.ts';
  import { get } from './translations/index.ts';

  /** A pair is of one length and starts at one moment, or the switch would jump in the song (`player.test.ts`). */
  const SAMPLES: Record<Service, { before: string; after: string }> = {
    recording: { before: recordingBefore, after: recordingAfter },
    mix: { before: mixBefore, after: mixAfter },
    mastering: { before: masteringBefore, after: masteringAfter },
  };

  let { name }: { name: Service } = $props();

  const { t } = get();
  const sample = $derived(SAMPLES[name]);
  /** What the switch does, read after what it shows. */
  const next = (key: 'common.to_processed' | 'common.to_unprocessed') => ` ${t(key)}`;
</script>

<div class="audio" role="group" aria-label={t('common.sample')} data-before={sample.before} data-after={sample.after}>
  <button class="toggle" type="button"><i></i><span class="now">{t('common.processed')}</span><span class="sr next">{next('common.to_unprocessed')}</span></button>
  <button class="player" type="button" aria-label={t('common.play')}>{@html play}{@html pause}</button>
  <p class="note sr" role="status"></p>
</div>
<noscript>
  <div class="tracks">
    <div>{t('common.unprocessed')}<audio controls preload="none" src={sample.before} aria-label={t('common.unprocessed')}></audio></div>
    <div>{t('common.processed')}<audio controls preload="none" src={sample.after} aria-label={t('common.processed')}></audio></div>
  </div>
</noscript>
{@html script(PLAYER, {
  PLAY: t('common.play'),
  PAUSE: t('common.pause'),
  BEFORE: t('common.unprocessed'),
  AFTER: t('common.processed'),
  TO_BEFORE: next('common.to_unprocessed'),
  TO_AFTER: next('common.to_processed'),
  LOADING: t('common.sample_loading'),
  FAILED: t('common.sample_failed'),
})}
