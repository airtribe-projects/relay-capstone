import { describe, expect, it } from 'vitest';
import { weakDatabaseCredential } from '../../../src/datasource/weak-credential.js';

describe('weakDatabaseCredential', () => {
  it('REQ-276: names a missing, default or user-name password, and passes a real one', () => {
    expect(weakDatabaseCredential('postgres://relay:relay@postgres:5432/relay')).toBe(
      'password equals the user name',
    );
    expect(weakDatabaseCredential('postgres://app:Postgres@db/relay')).toBe('a default password');
    expect(weakDatabaseCredential('postgres://app@db/relay')).toBe('no password in the URL');
    expect(weakDatabaseCredential('postgres://re%6Cay:relay@db/relay')).toBe(
      'password equals the user name',
    );
    expect(weakDatabaseCredential('postgres://relay_api:x9Kq2-long-random@db/relay')).toBeNull();
    expect(weakDatabaseCredential('not a url')).toBeNull();
  });

  it('REQ-276: checks the user and password pg connects with, query parameters first', () => {
    expect(weakDatabaseCredential('postgres://app:x9Kq2-long-random@db/relay?password=relay')).toBe(
      'a default password',
    );
    expect(
      weakDatabaseCredential('postgres://app:x9Kq2-long-random@db/relay?user=x9Kq2-long-random'),
    ).toBe('password equals the user name');
    expect(
      weakDatabaseCredential('postgres://app:relay@db/relay?password=x9Kq2-long-random'),
    ).toBeNull();
  });

  it('REQ-276: a repeated query parameter counts by its last value, as pg reads it', () => {
    expect(
      weakDatabaseCredential(
        'postgres://app:x9Kq2-long-random@db/relay?password=x9Kq2-long&password=relay',
      ),
    ).toBe('a default password');
    expect(
      weakDatabaseCredential(
        'postgres://app:x9Kq2-long-random@db/relay?user=x9Kq2-long-random&user=app',
      ),
    ).toBeNull();
  });
});
