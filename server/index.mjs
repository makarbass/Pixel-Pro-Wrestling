import { createGameServer } from './app.mjs';

const http = createGameServer();
http.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => console.log('Wrestling server listening on', http.address().port));
