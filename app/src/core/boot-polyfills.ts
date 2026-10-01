// Импортировать ПЕРВЫМ: tracespace/readable-stream используют Node globals.
// Vite aliases ведут на настоящие browser-модули (nextTick, env, Buffer),
// в Node тестах эти импорты разрешаются в штатные встроенные модули.
import process from 'process';
import { Buffer } from 'buffer';

const g = globalThis as unknown as { process: typeof process; Buffer: typeof Buffer; global: unknown };
g.process = process;
g.Buffer = Buffer;
g.global = globalThis;
