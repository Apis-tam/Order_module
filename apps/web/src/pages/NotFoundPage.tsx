import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div>
      <h1>Page not found</h1>
      <p>
        There is nothing at this address. <Link to="/">Go to the catalogue</Link>.
      </p>
    </div>
  );
}
