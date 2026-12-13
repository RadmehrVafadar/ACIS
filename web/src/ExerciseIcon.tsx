import { Braces } from '@keyline-icons/react/fill';

// Original 24px sprites share a pixel grid with the library's rooftop scene.
const covers = {
  'blog-django': {
    label: 'Publishing',
    drawing: (
      <>
        <path fill="#9371e5" d="M4 22v-4h2v-7h2V8h3V6h2V4h4V2h6v6h-2v4h-3v2h-3v2h-5v2H8v2H6v2z" />
        <path fill="#cab3ff" d="M6 16v-5h2V8h3V6h2V4h4V2h6v4h-4v2h-4v2h-2v2h-2v2H9v2zM13 14h3v-2h3v-2h2V8h-4v2h-2v2h-2z" />
        <path fill="#faf2ff" d="M2 23v-2h2v-2h2v-2h2v-2h2v-2h2v-2h2V9h2V7h3v2h-2v2h-2v2h-2v2h-2v2H9v2H7v2H5v2zM13 6V4h4V2h5v2h-4v2z" />
      </>
    ),
  },
  'invoice-totals': {
    label: 'Billing',
    drawing: (
      <>
        <path fill="#bc6d42" d="M4 4h17v17H4zM6 21h3v2H6zM12 21h3v2h-3zM18 21h3v2h-3z" />
        <path fill="#ffd180" d="M3 1h3v2h3V1h4v2h3V1h3v19h-3v-2h-3v2H9v-2H6v2H3z" />
        <path fill="#fff3c1" d="M3 1h2v17H3zM6 15h10v1H6z" />
        <path fill="#994820" d="M6 6h2V5h2v1h2v1H8v1h4v4h-2v1H8v-1H6v-1h4v-1H6zM14 6h3v2h-3zM14 10h3v2h-3z" />
      </>
    ),
  },
  'delivery-retries': {
    label: 'Event processing',
    drawing: (
      <>
        <path fill="#74ddc0" d="M2 6h3V5h3V4h3V3h3v1h3v1h3v1h2v13h-3v1h-3v1h-3v1h-3v-1H7v-1H4v-1H2z" />
        <path fill="#268c86" d="M12 10h3V9h3V8h3V7h1v12h-3v1h-3v1h-3v1h-1z" />
        <path fill="#baffde" d="M2 6h3V5h3V4h3V3h3v1h3v1h3v1h2v1h-3v1h-3v1h-3v1h-3V9H7V8H4V7H2z" />
        <path fill="#38a69f" d="M7 5h3v1h3v1h3v1h2v5h-2v-3h-1V9h-2V8h-3V7H7zM4 14h3v1h2v2H6v-1H4z" />
        <path fill="#edffeb" d="M4 13h3v1h2v2H7v-1H4z" />
      </>
    ),
  },
  'blog-node': {
    label: 'Publishing',
    drawing: (
      <>
        <path fill="#5271ca" d="M5 4h16v18H5z" />
        <path fill="#a0ceff" d="M4 2h15v18H4z" />
        <path fill="#e4f7ff" d="M5 16h14v3H5zM9 5h7v3H9z" />
        <path fill="#658ded" d="M5 2h2v14H5zM9 10h5v1H9z" />
        <path fill="#364584" d="M2 4h4v2H2zM2 9h4v2H2zM2 14h4v2H2zM2 18h4v2H2z" />
        <path fill="#ffba83" d="M14 16h3v7h-1v-1h-1v1h-1z" />
      </>
    ),
  },
  'room-booking': {
    label: 'Scheduling',
    drawing: (
      <>
        <path fill="#b64e83" d="M3 6h19v15H3z" />
        <path fill="#ffe2e6" d="M2 6h18v13H2z" />
        <path fill="#f37ea7" d="M2 4h18v5H2z" />
        <path fill="#813d72" d="M5 2h3v5H5zM14 2h3v5h-3z" />
        <path fill="#eba3c3" d="M5 11h2v2H5zM10 11h2v2h-2zM15 11h2v2h-2zM5 15h2v2H5zM15 15h2v2h-2z" />
        <path fill="#ba3972" d="M10 15h2v2h-2z" />
      </>
    ),
  },
  'ticket-pagination': {
    label: 'API pagination',
    drawing: (
      <>
        <path fill="#66914c" d="M4 8h18v4h-2v4h2v4H4v-4h2v-4H4z" />
        <path fill="#c7e488" d="M2 5h19v4h-2v4h2v4H2v-4h2V9H2z" />
        <path fill="#f8ffca" d="M2 5h19v2H2zM15 8h1v2h-1zM15 12h1v2h-1zM15 16h1v1h-1z" />
        <path fill="#5c8b41" d="M9 8h2v2h2v2h-2v2H9v-2H7v-2h2z" />
      </>
    ),
  },
};

const cover = (id: string) => covers[id as keyof typeof covers];
export const topic = (id: string) => cover(id)?.label ?? 'Debugging';

export function ExerciseIcon({ id }: { id: string }) {
  const drawing = cover(id)?.drawing;
  return drawing ? (
    <svg className="pixel-icon" aria-hidden="true" viewBox="0 0 24 24" shapeRendering="crispEdges">
      {drawing}
    </svg>
  ) : <Braces aria-hidden="true" size={32} />;
}
