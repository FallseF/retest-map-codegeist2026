import { beforeEach, vi } from 'vitest';
import { fakeApi, fakeKvs, fakeRoute, forge } from './fakeForge';

vi.mock('@forge/kvs', () => ({ default: fakeKvs, kvs: fakeKvs }));
vi.mock('@forge/api', () => ({ default: fakeApi, route: fakeRoute }));

beforeEach(() => forge.reset());
