from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException


class ApiError(HTTPException):
    def __init__(self, status, code, message, *, fields=None, context=None):
        super().__init__(status, message)
        self.code = code
        self.fields = fields or {}
        self.context = context or {}


def not_found():
    return ApiError(404, "not_found", "Запись не найдена")


def handle_error(request: Request, exc: Exception):
    codes = {401: "unauthenticated", 403: "forbidden", 404: "not_found", 405: "method_not_allowed"}
    if isinstance(exc, RequestValidationError):
        fields = {}
        for error in exc.errors():
            key = ".".join(map(str, error["loc"][1:])) or "body"
            fields[key] = str(error.get("ctx", {}).get("error") or "Проверьте значение поля")
        exc = ApiError(422, "validation_error", "Проверьте введённые данные.", fields=fields)
    elif isinstance(exc, HTTPException) and not isinstance(exc, ApiError):
        message = {404: "Адрес не найден", 405: "Метод не поддерживается"}.get(exc.status_code, exc.detail)
        exc = ApiError(exc.status_code, codes.get(exc.status_code, "http_error"), message)
    elif not isinstance(exc, ApiError):
        exc = ApiError(500, "internal_error", "Не удалось выполнить запрос. Повторите попытку.")
    return JSONResponse({"error": {"code": exc.code, "message": exc.detail,
                                   "fields": exc.fields, "context": exc.context}},
                        status_code=exc.status_code)


async def check_origin(request: Request):
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        origin = request.headers.get("origin")
        if origin is not None and origin != f"{request.url.scheme}://{request.url.netloc}":
            raise ApiError(403, "forbidden", "Отправьте запрос со страницы приложения.")
