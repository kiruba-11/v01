import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import ThemeButton from './ThemeButton';

export default function NotebookHeaderActions() {
  return <div className="workspace-global">
    <Link className="work-button notebook-create" to="/dashboard" state={{ createNotebook: true }} aria-label="Create notebook" title="Create notebook">
      <Plus size={16} /><span>New notebook</span>
    </Link>
    <ThemeButton />
  </div>;
}
