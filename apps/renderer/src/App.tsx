import React, { useEffect, useState } from 'react';

export function App() {
  const [pong, setPong] = useState<string>('...');
  useEffect(() => { (window as any).jobhunt?.ping().then(setPong); }, []);
  return <div style={{ padding: 24, fontFamily: 'system-ui' }}>
    <h1>JobHunt</h1>
    <p>Bridge: {pong}</p>
  </div>;
}
