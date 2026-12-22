from fastapi import APIRouter, Request, Response
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app import auth, schemas
from app.dependencies import Admin, Current, DB, ObjectId
from app.errors import ApiError, not_found
from app.models import Meter, User

router = APIRouter(tags=["Пользователи"])


@router.post("/auth/register", status_code=201, response_model=schemas.UserOut)
def register(body: schemas.UserRegister, request: Request, response: Response, db: DB):
    user = User(username=body.username.casefold(), email=body.email.casefold(),
                full_name=body.full_name, password_hash=auth.hash_password(body.password), role="user")
    db.add(user)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise ApiError(409, "duplicate_account", "Этот логин или адрес почты уже занят.") from exc
    auth.set_session_cookie(response, user.id, request.url.scheme == "https")
    return user


@router.post("/auth/login", response_model=schemas.UserOut)
def login(body: schemas.UserLogin, request: Request, response: Response, db: DB):
    user = db.scalar(select(User).where(User.username == body.username.casefold()))
    if not user or not auth.verify_password(body.password, user.password_hash):
        raise ApiError(401, "invalid_credentials", "Неверный логин или пароль.")
    if user.is_blocked:
        raise ApiError(403, "blocked", "Аккаунт заблокирован администратором.")
    auth.set_session_cookie(response, user.id, request.url.scheme == "https")
    return user


@router.get("/auth/me", response_model=schemas.UserOut)
def me(user: Current):
    return user


@router.post("/auth/logout", status_code=204)
def logout(response: Response):
    auth.clear_session_cookie(response)


@router.get("/admin/users", response_model=list[schemas.UserWithCount])
def list_users(db: DB, admin: Admin):
    counts = (select(Meter.user_id, func.count().label("n")).where(Meter.archived_at.is_(None))
              .group_by(Meter.user_id).subquery())
    query = select(User, counts.c.n).outerjoin(counts, User.id == counts.c.user_id).order_by(User.id)
    return [dict(schemas.UserOut.model_validate(user).model_dump(), meters_count=n or 0)
            for user, n in db.execute(query)]


@router.patch("/admin/users/{user_id}", response_model=schemas.UserOut)
def change_access(user_id: ObjectId, body: schemas.UserAdminUpdate, db: DB, admin: Admin):
    user = db.get(User, user_id)
    if user is None:
        raise not_found()
    if user.role == "admin" and not user.is_blocked and (body.role == "user" or body.is_blocked):
        other = db.scalar(select(User.id).where(User.id != user_id, User.role == "admin",
                                                User.is_blocked.is_(False)).limit(1))
        if other is None:
            raise ApiError(409, "last_admin", "Сначала назначьте другого действующего администратора.")
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(user, key, value)
    if user.role == "admin" and not user.is_blocked and auth.verify_password("admin123", user.password_hash):
        raise ApiError(422, "validation_error", "Для назначения администратором смените стандартный пароль.")
    db.commit()
    return user
