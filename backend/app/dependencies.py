from typing import Annotated

from fastapi import Depends, Path
from sqlalchemy.orm import Session

from app.auth import get_current_user, require_admin
from app.database import get_db
from app.models import User

DB = Annotated[Session, Depends(get_db)]
Current = Annotated[User, Depends(get_current_user)]
Admin = Annotated[User, Depends(require_admin)]
ObjectId = Annotated[int, Path(gt=0, le=2**63 - 1)]
