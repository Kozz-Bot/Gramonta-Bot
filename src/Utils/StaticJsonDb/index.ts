import fs from 'fs';
import path from 'node:path';

type EntityWithID = {
	id: string;
};

type DB<EntityName extends string, DataType extends EntityWithID> = {
	[key in EntityName]: DataType[];
};

/**
 * Currently it reads and writes to the file each single operation.
 * @param entityName
 * @param JsonPath
 * @returns
 */
export const useJsonDB = <DataType extends EntityWithID, EntityName extends string>(
	entityName: EntityName,
	inputPath: string
) => {
	const relative = path.relative(process.cwd(), path.resolve(inputPath));
	const JsonPath = process.env.KOZZ_TOKEN && relative.startsWith('src/')
		? path.join('.runtime', 'legacy-db', relative)
		: inputPath;
	const getDB = () => {
		let db: DB<EntityName, DataType>;
		try {
			const jsonAsString = fs.readFileSync(JsonPath, { encoding: 'utf-8' });
			db = JSON.parse(jsonAsString) as DB<EntityName, DataType>;
		} catch (error) {
			// Local runtime collections are not versioned; a fresh checkout starts empty.
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			db = {} as DB<EntityName, DataType>;
		}
		db[entityName] ??= [];
		return db;
	};

	const writeDB = (db: DB<EntityName, DataType>) => {
		fs.mkdirSync(path.dirname(JsonPath), { recursive: true, mode: 0o700 });
		fs.writeFileSync(JsonPath, JSON.stringify(db, undefined, '    '), {
			encoding: 'utf-8',
			mode: 0o600,
		});
	};

	const getAllEntities = () => getDB()[entityName];

	const addEntity = (newEntity: DataType) => {
		const db = getDB();
		if (db[entityName].some(u => u.id === newEntity.id)) {
			return;
		}

		db[entityName].push(newEntity);
		writeDB(db);
	};

	const removeEntity = (entityID: string) => {
		const db = getDB();
		db[entityName] = db[entityName].filter(entity => entity.id !== entityID);
		writeDB(db);
	};

	const getEntityById = (entityId: string): DataType | undefined =>
		getAllEntities().find(entity => entity.id === entityId);

	const updateEntity = (id: string, newEntity: Partial<DataType>) => {
		const db = getDB();
		db[entityName] = db[entityName].map(entity =>
			entity.id === id ? { ...entity, ...newEntity } : entity
		);
		writeDB(db);
	};

	const upsertEntity = async (user: DataType) => {
		const maybeEntity = getEntityById(user.id);
		if (!maybeEntity) {
			return addEntity(user);
		} else {
			return updateEntity(user.id, user);
		}
	};

	return {
		getAllEntities,
		addEntity,
		removeEntity,
		getEntityById,
		updateEntity,
		upsertEntity,
	};
};
