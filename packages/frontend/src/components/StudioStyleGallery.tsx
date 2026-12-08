import { useState } from 'react';
import { Play } from 'lucide-react';

export const renderedVideoStyles = [
  { value: 'stickman', label: 'Stickman Animation' },
  { value: 'whiteboard-story', label: 'Whiteboard Storytelling' },
  { value: 'cinematic', label: 'Cinematic Animated Explainer' },
  { value: 'educational', label: 'Educational Motion Graphics' },
  { value: 'character', label: '2D Character Storytelling' },
  { value: 'motion', label: 'Animated Motion Graphics' },
  { value: 'whiteboard', label: 'Whiteboard Animation' },
  { value: 'documentary', label: 'Cinematic Documentary' },
  { value: 'infographic', label: 'Animated Infographic' },
  { value: 'illustrated', label: '2D Illustrated Explainer' },
  { value: '3d', label: '3D Visual Explainer' },
  { value: 'editorial', label: 'Editorial Style' },
  { value: 'reference', label: 'Reference-inspired Explainer' },
];
export const videoStyles = [{ value: 'auto', label: 'Auto Select (Arivu)' }, ...renderedVideoStyles];

const asset = (style: string, extension: string) => `/studio-styles/${style}.${extension}`;

export default function StudioStyleGallery({ selected, onSelect }: { selected: string; onSelect: (style: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [playingStyle, setPlayingStyle] = useState('');
  const current = renderedVideoStyles.find(item => item.value === selected);
  const visible = expanded ? renderedVideoStyles : renderedVideoStyles.slice(0, 4);

  return <section className="studio-style-gallery" aria-label="Style preview gallery">
    <div className="studio-style-heading">
      <h3>Style previews</h3>
      {current && <button className="work-button" type="button" aria-expanded={playingStyle === selected}
        onClick={() => setPlayingStyle(value => value === selected ? '' : selected)}>
        <Play size={14} aria-hidden="true" /> {playingStyle === selected ? 'Hide sample' : 'Play selected sample'}
      </button>}
    </div>
    {current && playingStyle === selected && <video className="studio-style-sample" key={selected} controls playsInline muted autoPlay
      aria-label={current.label + ' sample'} poster={asset(selected, 'jpg')} src={asset(selected, 'mp4')} preload="metadata" />}
    {!current && <p className="work-muted">Arivu chooses a style from the notebook sources when you generate.</p>}
    <div className="studio-style-grid">
      {visible.map(style => <button type="button" className="studio-style-card" key={style.value} aria-pressed={selected === style.value}
        onClick={() => { setPlayingStyle(''); onSelect(style.value); }}>
        <img src={asset(style.value, 'jpg')} alt="" loading="lazy" width={480} height={270} />
        <span>{style.label}</span>
      </button>)}
    </div>
    <button type="button" className="work-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? 'Show fewer styles' : `Show all ${renderedVideoStyles.length} styles`}
    </button>
  </section>;
}
