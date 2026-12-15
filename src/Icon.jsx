const paths = {
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  eyeOff: 'M3 3l18 18 M10 5.2c.7-.1 1.3-.2 2-.2 6 0 10 7 10 7a19 19 0 0 1-4 4.3 M14 18.8c-.7.1-1.3.2-2 .2-6 0-10-7-10-7a19 19 0 0 1 4-4.3',
  create: 'M4 5h16v14H4z M12 9v6 M9 12h6',
  join: 'M12 4h7v16h-7 M3 12h12 M11 8l4 4-4 4',
  quizzes: 'M7 3h12v15H7z M4 7v14h12 M10 7h6 M10 11h6',
  trophy: 'M8 3h8v6a4 4 0 0 1-8 0V3ZM8 5H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4m-4 2v5m-4 3h8m-7 0v-2h6v2',
};

export default function Icon({ name }) {
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
