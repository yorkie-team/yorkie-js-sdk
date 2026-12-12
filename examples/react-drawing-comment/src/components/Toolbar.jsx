import { penColors, penSizes } from '../ink';
import { EraserIcon, PenIcon } from './icons';

const colorNames = [
  'Black',
  'Red',
  'Orange',
  'Yellow',
  'Green',
  'Blue',
  'Purple',
  'Gray',
  'White',
];

/**
 * `Toolbar` holds the sketching tools shown in comment mode: pen or eraser,
 * three stroke sizes and nine colors.
 */
export default function Toolbar({ tool, size, color, onChange }) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Sketch tools">
      <div className="toolbar-group">
        <button
          type="button"
          className="tool-button"
          aria-pressed={tool === 'pen'}
          aria-label="Pen"
          title="Pen"
          onClick={() => onChange({ tool: 'pen' })}
        >
          <PenIcon />
        </button>
        <button
          type="button"
          className="tool-button"
          aria-pressed={tool === 'eraser'}
          aria-label="Eraser"
          title="Eraser"
          onClick={() => onChange({ tool: 'eraser' })}
        >
          <EraserIcon />
        </button>
      </div>
      <div className="toolbar-group">
        {penSizes.map((s) => (
          <button
            key={s}
            type="button"
            className="tool-button"
            aria-pressed={tool === 'pen' && size === s}
            aria-label={`Stroke size ${s}`}
            title={`Size ${s}`}
            onClick={() => onChange({ tool: 'pen', size: s })}
          >
            <span
              className="size-dot"
              style={{ width: s + 2, height: s + 2 }}
            />
          </button>
        ))}
      </div>
      <div className="toolbar-group toolbar-colors">
        {penColors.map((c, i) => (
          <button
            key={c}
            type="button"
            className="tool-button color-button"
            aria-pressed={tool === 'pen' && color === c}
            aria-label={colorNames[i]}
            title={colorNames[i]}
            onClick={() => onChange({ tool: 'pen', color: c })}
          >
            <span className="color-swatch" style={{ background: c }} />
          </button>
        ))}
      </div>
    </div>
  );
}
