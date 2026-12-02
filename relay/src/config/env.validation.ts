import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
    NODE_ENV: Joi.string()
        .valid('development', 'production', 'test')
        .default('development'),

    PORT: Joi.number()
        .port()
        .default(3001),

    CORS_ORIGIN: Joi.string()
        .default('http://localhost:3000'),

    SPOOL_DIR: Joi.string()
        .default('./.spool'),

    MAX_FILE_SIZE_BYTES: Joi.number()
        .integer()
        .positive()
        .default(1024 * 1024 * 1024),

    MAX_SPOOL_SIZE_BYTES: Joi.number()
        .integer()
        .positive()
        .default(10 * 1024 * 1024 * 1024),
});
