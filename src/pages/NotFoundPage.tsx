import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';

export function NotFound() {
  return (
    <div className="container page">
      <div className="notice">
        <Search />
        Page not found<span>The page you’re looking for has moved or doesn’t exist.</span>
        <Link className="button" to="/">
          Back to home
        </Link>
      </div>
    </div>
  );
}
