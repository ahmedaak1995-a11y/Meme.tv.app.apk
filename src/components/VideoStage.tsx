import { AdaptivePlayer } from './player/AdaptivePlayer';
import type { AdaptivePlayerProps } from './player/playerTypes';

export type VideoStageProps = AdaptivePlayerProps;

export function VideoStage(props: VideoStageProps) {
  return <AdaptivePlayer {...props} />;
}
