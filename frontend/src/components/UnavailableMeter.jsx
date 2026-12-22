import { Link } from 'react-router-dom';

export function UnavailableMeter() {
  return (
    <section className="panel empty space-y-4">
      <h1>Прибор не найден или недоступен</h1>
      <Link className="btn primary" to="/meters">Выбрать прибор</Link>
    </section>
  );
}
