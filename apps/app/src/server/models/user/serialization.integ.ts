import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import UpdatePost from '../update-post';

describe('User document JSON serialization', () => {
  // biome-ignore lint/suspicious/noImplicitAnyLet: the User model factory is untyped JS
  let User;

  const toJson = (value: unknown) => JSON.parse(JSON.stringify(value));

  const createUser = (username: string, isEmailPublished: boolean) =>
    User.create({
      name: username,
      username,
      email: `${username}@example.com`,
      password: 'password-value',
      apiToken: `${username}-api-token`,
      isEmailPublished,
    });

  beforeAll(async () => {
    await getInstance();
    User = mongoose.model('User');
  });

  afterEach(async () => {
    await User.deleteMany({ username: /^serialization-/ });
    await UpdatePost.deleteMany({ pathPattern: '/serialization' });
  });

  it('serializes the public fields, including a published email', async () => {
    const user = await createUser('serialization-published', true);

    const json = toJson(user);

    expect(json).not.toHaveProperty('password');
    expect(json).not.toHaveProperty('apiToken');
    expect(json.email).toBe('serialization-published@example.com');
  });

  it('follows the email publication setting', async () => {
    const user = await createUser('serialization-unpublished', false);

    expect(toJson(user)).not.toHaveProperty('email');
  });

  it('applies to a user populated into another document', async () => {
    const creator = await createUser('serialization-creator', false);
    await UpdatePost.createUpdatePost('/serialization', 'general', creator);

    const settings = toJson(await UpdatePost.findAll());
    const setting = settings.find(
      (s: { pathPattern: string }) => s.pathPattern === '/serialization',
    );

    expect(setting.creator.username).toBe('serialization-creator');
    expect(setting.creator).not.toHaveProperty('password');
    expect(setting.creator).not.toHaveProperty('apiToken');
    expect(setting.creator).not.toHaveProperty('email');
  });
});
