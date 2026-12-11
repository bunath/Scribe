import { Audio, AudioPlayer, AudioSkin } from "@videojs/react/audio";
import { Video, VideoPlayer, VideoSkin } from "@videojs/react/video";
import "@videojs/react/audio/skin.css";
import "@videojs/react/video/skin.css";

export default function VideoJsPlayer({ url, name, audio }: { url: string; name: string; audio: boolean }) {
  return audio
    ? <AudioPlayer title={name}><AudioSkin className="scribe-audio-skin"><Audio src={url} preload="metadata" aria-label={name} /></AudioSkin></AudioPlayer>
    : <VideoPlayer title={name}><VideoSkin className="scribe-video-skin"><Video src={url} preload="metadata" playsInline aria-label={name} /></VideoSkin></VideoPlayer>;
}
